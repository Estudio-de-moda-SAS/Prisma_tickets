/**
 * Handlers del núcleo de solicitudes (tickets): lectura, creación, movimiento,
 * edición, borrado, búsqueda y filtrado.
 *
 * Registrados en {@link requestHandlers} y despachados desde el Edge Function
 * único vía el envelope `{ action, payload }`. Es el módulo central de PRISMA:
 * concentra el ciclo de vida completo del ticket y orquesta efectos colaterales
 * (auto-asignación de sprint, reglas de automatización, notificaciones,
 * correos, sincronización de bug reports y auditoría).
 *
 * Dos patrones transversales importantes:
 * - **`chunkedIn`**: todo `.in('Request_ID', ...)` con arreglos grandes se
 *   procesa en lotes de `IN_CHUNK` para no reventar el límite de URL de
 *   PostgREST (que devuelve 500 con boards grandes). Los resultados se combinan,
 *   se reordenan globalmente y recién ahí se recortan.
 * - **Efectos best-effort**: automatizaciones, correos y notificaciones van
 *   envueltos en try/catch para que nunca tumben la operación principal.
 *
 * @module
 */
import type { ActionHandler } from "../shared/types.ts";
// @ts-ignore
import { attachCriteriaSummary } from "../shared/criteria.ts";
// @ts-ignore
import { dispatchEvent, notifyEvent } from "./notifyEvent.ts";
// @ts-ignore
import {
  getRequestParticipants,
  notifyAssignment,
  notifyColumnMove,
  notifyRequestCreated,
  planColumnTransition,
} from "../shared/requests.ts";
// @ts-ignore
import {
  BASE_SELECT,
  BASE_SELECT_LIGHT,
  DETAIL_SELECT,
  STATS_SELECT,
} from "../shared/selects.ts";
// @ts-ignore
import { logHistory, diffFields, diffFormData } from "../lib/history.ts";
// @ts-ignore
import {
  fetchAssetsByEmail,
  isSnipeItConfigured,
  createTicketMaintenance,
} from "../lib/snipeit.ts";

/** ID de la columna "Historial" (tickets archivados fuera del flujo activo). */
const HISTORIAL_COLUMN_ID = 9;
/** Tope inicial de filas de historial que se traen antes de paginar. */
const HISTORIAL_INITIAL_LIMIT = 50; // ajustable

// ⬇️ PEGÁ AQUÍ, justo debajo de las constantes existentes
/** Tamaño de lote para los `.in('Request_ID', ...)` — mantiene la URL bajo el límite de PostgREST. */
const IN_CHUNK = 120;

/**
 * Ejecuta una consulta `.in()` en lotes y concatena los resultados.
 *
 * Parte `ids` en tandas de `IN_CHUNK`, invoca `build(slice)` por cada una y
 * acumula las filas. Evita el 500 de PostgREST por URL demasiado larga cuando
 * hay muchos IDs. No reordena: el orden final es responsabilidad del llamador.
 *
 * @param supabase - Cliente de Supabase (service role).
 * @param ids - IDs a consultar en lotes.
 * @param build - Fábrica que arma la query para un sub-arreglo de IDs.
 * @returns Todas las filas de todas las tandas, concatenadas.
 */
async function chunkedIn(
  supabase: any,
  ids: string[],
  build: (slice: string[]) => any,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const { data, error } = await build(ids.slice(i, i + IN_CHUNK));
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as Record<string, unknown>[]));
  }
  return out;
}

/**
 * Mapa de handlers de solicitudes indexado por nombre de acción.
 *
 * Consumido por el dispatcher del Edge Function; cada clave corresponde al
 * `action` recibido en el envelope `{ action, payload }`.
 */
export const requestHandlers: Record<string, ActionHandler> = {
  /**
   * Lista todas las solicitudes de un board con su resumen de criterios.
   *
   * @param payload - `{ boardId }`.
   * @returns Solicitudes ordenadas por fecha descendente, con resumen de criterios adjunto.
   */
  fetchAllByBoard: async (payload, { supabase }) => {
    const { boardId } = payload as { boardId: number };
    const { data, error } = await supabase
      .from("TBL_Requests")
      .select(BASE_SELECT)
      .eq("Request_Board_ID", boardId)
      .order("Request_Created_At", { ascending: false });
    if (error) throw new Error(error.message);
    return attachCriteriaSummary(data as Record<string, unknown>[], supabase);
  },

  /**
   * Lista las solicitudes de un board donde el usuario fue mencionado.
   *
   * Resuelve primero los `Request_ID` de participación vía mención
   * (`Added_Via = 'mention'`) y luego hidrata las que pertenezcan al board.
   *
   * @param payload - `{ userId, boardId }`.
   * @returns Solicitudes con mención al usuario, con resumen de criterios.
   */
  fetchMyMentions: async (payload, { supabase }) => {
    const { userId, boardId } = payload as { userId: number; boardId: number };
    const { data: links, error: linksErr } = await supabase
      .from("TBL_Request_Participants")
      .select("Request_ID")
      .eq("User_ID", userId)
      .eq("Added_Via", "mention");
    if (linksErr) throw new Error(linksErr.message);
    const ids = (links as { Request_ID: string }[]).map((l) => l.Request_ID);
    if (ids.length === 0) return [];
    const { data, error } = await supabase
      .from("TBL_Requests")
      .select(BASE_SELECT)
      .in("Request_ID", ids)
      .eq("Request_Board_ID", boardId)
      .order("Request_Created_At", { ascending: false });
    if (error) throw new Error(error.message);
    return attachCriteriaSummary(data as Record<string, unknown>[], supabase);
  },

  /**
   * Lista las solicitudes de un equipo (por código), separando activas e historial.
   *
   * Resuelve el board team por `teamCode`, obtiene sus `Request_ID` y trae, vía
   * `chunkedIn`, dos conjuntos: las columnas activas (sin límite) y el historial
   * (columna `HISTORIAL_COLUMN_ID`, con tope de `HISTORIAL_INITIAL_LIMIT`). El
   * historial se combina, se reordena globalmente por fecha e ID descendente y
   * se recorta al límite antes de fusionarse con las activas.
   *
   * @param payload - `{ boardId, teamCode }`.
   * @returns Activas + historial recortado, con resumen de criterios.
   */
  fetchByTeamCode: async (payload, { supabase }) => {
    const { boardId, teamCode } = payload as {
      boardId: number;
      teamCode: string;
    };
    const { data: teamData, error: teamErr } = await supabase
      .from("TBL_Board_Teams")
      .select("Board_Team_ID")
      .eq("Board_Team_Code", teamCode)
      .single();
    if (teamErr) throw new Error(teamErr.message);
    const { data: links, error: linksErr } = await supabase
      .from("TBL_Request_Team")
      .select("Request_Team_Request_ID")
      .eq("Request_Team_ID", teamData.Board_Team_ID);
    if (linksErr) throw new Error(linksErr.message);
    const ids = (links as { Request_Team_Request_ID: string }[]).map(
      (l) => l.Request_Team_Request_ID,
    );
    if (ids.length === 0) return [];

    // Columnas activas — sin límite, se concatenan todas las tandas
    const active = await chunkedIn(supabase, ids, (slice) =>
      supabase
        .from("TBL_Requests")
        .select(BASE_SELECT_LIGHT)
        .in("Request_ID", slice)
        .eq("Request_Board_ID", boardId)
        .neq("Request_Board_Column_ID", HISTORIAL_COLUMN_ID)
        .order("Request_Created_At", { ascending: false }),
    );

    // Historial — límite global de 50: se pide hasta 50 por tanda, se combina y se recorta
    const historialRaw = await chunkedIn(supabase, ids, (slice) =>
      supabase
        .from("TBL_Requests")
        .select(BASE_SELECT_LIGHT)
        .in("Request_ID", slice)
        .eq("Request_Board_ID", boardId)
        .eq("Request_Board_Column_ID", HISTORIAL_COLUMN_ID)
        .order("Request_Created_At", { ascending: false })
        .order("Request_ID", { ascending: false })
        .limit(HISTORIAL_INITIAL_LIMIT),
    );
    historialRaw.sort((a: any, b: any) => {
      const ca = String(a.Request_Created_At ?? "");
      const cb = String(b.Request_Created_At ?? "");
      if (ca !== cb) return ca > cb ? -1 : 1; // Created_At desc
      return String(a.Request_ID) > String(b.Request_ID) ? -1 : 1; // Request_ID desc
    });
    const historial = historialRaw.slice(0, HISTORIAL_INITIAL_LIMIT);

    const combined = [...active, ...historial];
    return attachCriteriaSummary(
      combined as Record<string, unknown>[],
      supabase,
    );
  },

  /**
   * Lista las solicitudes creadas por un usuario en un board.
   *
   * @param payload - `{ userId, boardId }`.
   * @returns Solicitudes del solicitante, con resumen de criterios.
   */
  fetchByRequestedBy: async (payload, { supabase }) => {
    const { userId, boardId } = payload as { userId: number; boardId: number };
    const { data, error } = await supabase
      .from("TBL_Requests")
      .select(BASE_SELECT)
      .eq("Request_Requested_By", userId)
      .eq("Request_Board_ID", boardId)
      .order("Request_Created_At", { ascending: false });
    if (error) throw new Error(error.message);
    return attachCriteriaSummary(data as Record<string, unknown>[], supabase);
  },

  /**
   * Lista las solicitudes de la columna "Sin categorizar" de un board.
   *
   * @param payload - `{ boardId }`.
   * @returns Solicitudes sin categorizar, ordenadas por fecha descendente.
   */
  fetchUncategorized: async (payload, { supabase }) => {
    const { boardId } = payload as { boardId: number };
    const { data: col, error: colErr } = await supabase
      .from("TBL_Board_Columns")
      .select("Board_Column_ID")
      .eq("Board_Column_Board_ID", boardId)
      .eq("Board_Column_Name", "Sin categorizar")
      .single();
    if (colErr) throw new Error(colErr.message);
    const { data, error } = await supabase
      .from("TBL_Requests")
      .select(BASE_SELECT)
      .eq(
        "Request_Board_Column_ID",
        (col as { Board_Column_ID: number }).Board_Column_ID,
      )
      .order("Request_Created_At", { ascending: false });
    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Trae el detalle completo de una solicitud por ID.
   *
   * Usa `maybeSingle`: un ID inexistente (ticket borrado, deep-link viejo, padre
   * huérfano) se considera "no encontrado" y devuelve `null`, no un 500. El
   * frontend decide qué mostrar.
   *
   * @param payload - `{ id }`.
   * @returns La solicitud con `DETAIL_SELECT`, o `null` si no existe.
   */
  fetchById: async (payload, { supabase }) => {
    const { id } = payload as { id: string };
    // maybeSingle: un ID inexistente (ticket borrado, deep-link viejo, padre
    // huérfano) es "no encontrado", no un error 500. Devolvemos null y el
    // frontend decide qué mostrar.
    const { data, error } = await supabase
      .from("TBL_Requests")
      .select(DETAIL_SELECT)
      .eq("Request_ID", id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) console.log(`[fetchById] no encontrado: ${id}`);
    return data;
  },

  /**
   * Crea una solicitud nueva con todas sus relaciones y efectos colaterales.
   *
   * Flujo:
   * 1. Toma el snapshot inmutable del esquema de la plantilla.
   * 2. Inserta la solicitud (`Request_ID` lo genera el DEFAULT).
   * 3. Detecta si el solicitante es externo (rol distinto de `admin`/`ti_member`);
   *    este flag se reutiliza para el sprint y el correo.
   * 4. Si el solicitante es externo y no vino sprint, intenta auto-asignar el
   *    primer sprint futuro con capacidad externa disponible (best-effort).
   * 5. Ejecuta las reglas de automatización de `solicitud_creada` (best-effort).
   * 6. Si la solicitud es externa por departamento, notifica a los miembros de
   *    los sub-equipos destino (best-effort).
   * 7. Envía el correo `ticket_recibido` solo a solicitantes externos (best-effort).
   *
   * Nota sobre "externo": para la notificación a sub-equipos se usa el criterio
   * real `Department_ID !== TI_DEPARTMENT_ID`, no el flag por rol —porque el rol
   * `ti_member` no existe como valor en `TBL_Users.User_Role` (solo hay
   * `admin`/`member`), y usarlo trataría a los miembros de TI como externos.
   *
   * @param payload - Datos del ticket, equipos/labels/sprint destino, flags y `formData`.
   * @returns La solicitud creada (`BASE_SELECT`); incluye `_autoAssignedSprint`
   *          cuando se auto-asignó un sprint.
   */
  createRequest: async (payload, { supabase, auth }) => {
    const p = payload as {
      boardId: number;
      columnId: number;
      requestedBy: number;
      templateId: number;
      titulo: string;
      descripcion: string;
      score: number;
      equipoIds: number[];
      requesterDepartmentId: number | null;
      labelIds: number[];
      sprintId: number | null;
      estimatedHours: number | null;
      parentId: string | null;
      requesterTeamId: number | null;
      isConfidential: boolean | null;
      formData?: Record<string, unknown>;
      /** IDs de activos de Snipe-IT elegidos por quien crea el ticket. */
      snipeAssetIds?: number[];
    };
    const { data: tplData } = await supabase
      .from("TBL_Requests_Templates")
      .select("Request_Template_Form_Schema")
      .eq("Request_Template_ID", p.templateId)
      .single();
    const schemaSnapshot = tplData?.Request_Template_Form_Schema ?? [];

    const { data: inserted, error: insErr } = await supabase
      .from("TBL_Requests")
      .insert({
        Request_Board_ID: p.boardId,
        Request_Board_Column_ID: p.columnId,
        Request_Requested_By: p.requestedBy,
        Request_Template_ID: p.templateId,
        Request_Title: p.titulo,
        Request_Description: p.descripcion,
        Request_Score: p.score,
        Request_Progress: 0,
        Request_Created_At: new Date().toISOString(),
        Request_Estimated_Hours: p.estimatedHours ?? null,
        Request_Parent_ID: p.parentId ?? null,
        Request_Requester_Team_ID: p.requesterTeamId ?? null,
        Request_Is_Confidential: p.isConfidential ?? false,
        Request_Form_Data: p.formData ?? {},
        Request_Template_Schema_Snapshot: schemaSnapshot,
        Request_Requester_Department_ID: p.requesterDepartmentId ?? null,
      })
      .select("Request_ID")
      .single();
    if (insErr) throw new Error(insErr.message);
    const newId = (inserted as { Request_ID: string }).Request_ID;

    // ── Detección de rol: se usa para sprint Y para el correo ─────────────
    let isExternalRequester = false;
    {
      const { data: userRoleRow } = await supabase
        .from("TBL_Users")
        .select("User_Role")
        .eq("User_ID", p.requestedBy)
        .single();
      const userRole = (userRoleRow as any)?.User_Role as string | undefined;
      isExternalRequester = userRole !== "admin" && userRole !== "ti_member";
    }

    // ── Auto-asignación de sprint para usuarios externos ──────────────────
    let resolvedSprintId: number | null = p.sprintId;
    let autoAssignedSprint: Record<string, unknown> | null = null;

    if (p.sprintId === null && p.equipoIds.length > 0) {
      try {
        if (isExternalRequester) {
          const teamId = p.equipoIds[0];
          const nowIso = new Date().toISOString();

          const { data: futureSprints } = await supabase
            .from("TBL_Sprint")
            .select(
              "Sprint_ID, Sprint_Text, Sprint_Start_Date, Sprint_End_Date",
            )
            .gt("Sprint_Start_Date", nowIso)
            .order("Sprint_Start_Date", { ascending: true });

          if (futureSprints && (futureSprints as any[]).length > 0) {
            const sprintIds = (futureSprints as any[]).map(
              (s: any) => s.Sprint_ID,
            );

            const { data: capRows } = await supabase
              .from("TBL_Sprint_Team_Capacity")
              .select("Sprint_ID, External_Capacity")
              .eq("Board_Team_ID", teamId)
              .in("Sprint_ID", sprintIds);
            const capMap: Record<number, number> = {};
            for (const c of (capRows ?? []) as any[])
              capMap[c.Sprint_ID] = c.External_Capacity;

            const countMap: Record<number, number> = {};
            const { data: srLinks } = await supabase
              .from("TBL_Request_Sprint")
              .select("Request_Sprint_ID, Request_Sprint_Request_ID")
              .in("Request_Sprint_ID", sprintIds);

            if ((srLinks as any[])?.length > 0) {
              const linkedIds = [
                ...new Set(
                  (srLinks as any[]).map(
                    (r: any) => r.Request_Sprint_Request_ID,
                  ),
                ),
              ];

              const { data: teamLinks } = await supabase
                .from("TBL_Request_Team")
                .select("Request_Team_Request_ID")
                .eq("Request_Team_ID", teamId)
                .in("Request_Team_Request_ID", linkedIds);
              const teamReqSet = new Set(
                (teamLinks ?? []).map((r: any) => r.Request_Team_Request_ID),
              );

              if (teamReqSet.size > 0) {
                const { data: reqUsers } = await supabase
                  .from("TBL_Requests")
                  .select("Request_ID, Request_Requested_By")
                  .in("Request_ID", [...teamReqSet]);

                const rIds = [
                  ...new Set(
                    (reqUsers ?? []).map((r: any) => r.Request_Requested_By),
                  ),
                ];
                if (rIds.length > 0) {
                  const { data: roleRows } = await supabase
                    .from("TBL_Users")
                    .select("User_ID, User_Role")
                    .in("User_ID", rIds);
                  const extUserSet = new Set(
                    (roleRows ?? [])
                      .filter(
                        (u: any) =>
                          u.User_Role !== "admin" &&
                          u.User_Role !== "ti_member",
                      )
                      .map((u: any) => u.User_ID),
                  );
                  const extReqSet = new Set(
                    (reqUsers ?? [])
                      .filter((r: any) =>
                        extUserSet.has(r.Request_Requested_By),
                      )
                      .map((r: any) => r.Request_ID),
                  );
                  for (const sr of srLinks as any[]) {
                    if (
                      teamReqSet.has(sr.Request_Sprint_Request_ID) &&
                      extReqSet.has(sr.Request_Sprint_Request_ID)
                    ) {
                      countMap[sr.Request_Sprint_ID] =
                        (countMap[sr.Request_Sprint_ID] ?? 0) + 1;
                    }
                  }
                }
              }
            }

            for (const sp of futureSprints as any[]) {
              const cap = capMap[sp.Sprint_ID] ?? 20;
              const count = countMap[sp.Sprint_ID] ?? 0;
              if (count < cap) {
                resolvedSprintId = sp.Sprint_ID;
                autoAssignedSprint = sp;
                break;
              }
            }
          }
        }
      } catch (_assignErr) {
        /* no bloquear la creación del ticket */
      }
    }
    // ── /Auto-asignación ──────────────────────────────────────────────────

    const ops = [];
    if (p.equipoIds.length > 0)
      ops.push(
        supabase.from("TBL_Request_Team").insert(
          p.equipoIds.map((tid) => ({
            Request_Team_Request_ID: newId,
            Request_Team_ID: tid,
          })),
        ),
      );
    if (p.labelIds.length > 0)
      ops.push(
        supabase.from("TBL_Request_Labels").insert(
          p.labelIds.map((lid) => ({
            Request_Labels_Request_ID: newId,
            Request_Labels_Label_ID: lid,
          })),
        ),
      );
    if (resolvedSprintId !== null)
      ops.push(
        supabase.from("TBL_Request_Sprint").insert({
          Request_Sprint_Request_ID: newId,
          Request_Sprint_ID: resolvedSprintId,
        }),
      );
    await Promise.all(ops);
    const ActivosID = [
      ...new Set((p.snipeAssetIds ?? []).filter(Number.isInteger)),
    ];
    if (ActivosID.length > 0 && auth?.email && isSnipeItConfigured()) {
      try {
        const owned = (await fetchAssetsByEmail(auth.email)).filter((a) =>
          ActivosID.includes(a.id),
        );

        const appUrl = Deno.env.get("MAIL_APP_URL");
        const ticketUrl = appUrl ? `${appUrl}/ticket/${newId}` : null;

        const links = await Promise.all(
          owned.map(async (a) => {
            let maintenanceId: number | null = null;
            try {
              maintenanceId = await createTicketMaintenance({
                assetId: a.id,
                requestId: newId,
                title: p.titulo ?? "",
                ticketUrl,
              });
            } catch (mErr) {
              console.error(
                "[createRequest] mantenimiento Snipe-IT:",
                a.id,
                (mErr as Error).message,
              );
            }
            return { assetId: a.id, assetTag: a.assetTag, maintenanceId };
          }),
        );

        if (links.length > 0) {
          const { error: linkErr } = await supabase
            .from("TBL_Requests")
            .update({ Request_Snipe_Assets: links })
            .eq("Request_ID", newId);
          if (linkErr)
            console.error(
              "[createRequest] Request_Snipe_Assets:",
              linkErr.message,
            );
        }
      } catch (assetErr) {
        console.error("[createRequest] Snipe-IT:", (assetErr as Error).message);
      }
    }

    // ── Ejecutar reglas solicitud_creada ──────────────────
    try {
      const { data: autoRules } = await supabase
        .from("TBL_Automation_Rules")
        .select(
          "Rule_ID, Rule_Name, Rule_Team_ID, Rule_Action, Rule_Action_Value, Rule_Exec_Count",
        )
        .eq("Rule_Is_Active", true)
        .eq("Rule_Trigger", "solicitud_creada");

      for (const rule of (autoRules ?? []) as any[]) {
        const teamMatches =
          !rule.Rule_Team_ID || p.equipoIds.includes(rule.Rule_Team_ID);
        if (!teamMatches) continue;
        try {
          if (rule.Rule_Action === "asignar_resolutor") {
            const userId = parseInt(rule.Rule_Action_Value, 10);
            if (!isNaN(userId)) {
              await supabase.from("TBL_Requests_Assignments").upsert(
                {
                  Request_Assignment_ID: newId,
                  Request_Assignment_User_ID: userId,
                  Request_Assignment_At: new Date().toISOString(),
                },
                {
                  onConflict:
                    "Request_Assignment_ID,Request_Assignment_User_ID",
                },
              );
              dispatchEvent(
                "rule:asignar_resolutor",
                notifyAssignment(supabase, {
                  requestId: newId,
                  userId,
                  actorId: null,
                  reason: `Fuiste asignado automáticamente al ticket "${p.titulo}".`,
                }),
              );
            }
          } else if (rule.Rule_Action === "notificar_usuario") {
            let userIds: number[] = [];
            const val = rule.Rule_Action_Value as string;
            if (val === "solicitante") {
              userIds = [p.requestedBy];
            } else if (val === "todos") {
              const { data: freshAssign } = await supabase
                .from("TBL_Requests_Assignments")
                .select("Request_Assignment_User_ID")
                .eq("Request_Assignment_ID", newId);
              const aIds = ((freshAssign ?? []) as any[]).map(
                (a: any) => a.Request_Assignment_User_ID,
              );
              userIds = [...new Set([...aIds, p.requestedBy])];
            } else {
              const uid = parseInt(val, 10);
              if (!isNaN(uid)) userIds = [uid];
            }
            if (userIds.length > 0) {
              dispatchEvent(
                "rule:notificar_usuario",
                notifyEvent(supabase, {
                  eventKey: "automation",
                  requestId: newId,
                  actorId: null,
                  inApp: {
                    userIds,
                    type: "assignment",
                    title: `Automatización: ${rule.Rule_Name}`,
                    body: `Se creó la solicitud "${p.titulo}" y tienes una notificación activa para este evento.`,
                  },
                }),
              );
            }
          }
          await supabase
            .from("TBL_Automation_Rules")
            .update({
              Rule_Exec_Count: rule.Rule_Exec_Count + 1,
              Rule_Last_Exec_At: new Date().toISOString(),
            })
            .eq("Rule_ID", rule.Rule_ID);
        } catch (_ruleErr) {
          /* no bloquear la creación */
        }
      }
    } catch (_autoErr) {
      /* no bloquear la creación */
    }

    const { data, error } = await supabase
      .from("TBL_Requests")
      .select(BASE_SELECT)
      .eq("Request_ID", newId)
      .single();
    if (error) throw new Error(error.message);

    // ── Evento "solicitud creada" en segundo plano: correo "solicitud recibida"
    //    al solicitante + in-app a los sub-equipos si es externa (ver notifyRequestCreated).
    dispatchEvent(
      "createRequest",
      notifyRequestCreated(supabase, {
        requestId: newId,
        title: p.titulo ?? "",
        description: p.descripcion ?? "",
        requestedBy: p.requestedBy,
        requesterDepartmentId: p.requesterDepartmentId ?? null,
        equipoIds: p.equipoIds,
        autoAssignedSprint: autoAssignedSprint as Record<
          string,
          unknown
        > | null,
      }),
    );

    return autoAssignedSprint !== null
      ? { ...(data as object), _autoAssignedSprint: autoAssignedSprint }
      : data;
  },

  /**
   * Mueve una solicitud a otra columna, gestionando cierre/reapertura y efectos.
   *
   * Decide el efecto sobre el cierre con `planColumnTransition`: al cerrar por
   * primera vez fija `Request_Finished_At` y progreso 100; entre columnas que
   * cierran conserva la fecha; al reabrir (venía cerrado y la nueva columna no
   * cierra) los limpia. Luego registra en auditoría el
   * movimiento y el cierre/reapertura, sincroniza el bug report vinculado
   * (best-effort), deja un comentario automático si hubo reapertura, notifica a
   * los participantes, dispara los correos de cambio de columna (cada helper se
   * auto-omite según su slug) y ejecuta las reglas de automatización de
   * `columna_cambiada` (best-effort). Ningún efecto colateral puede tumbar el move.
   *
   * @param payload - `{ id, columnId, movedBy? }`.
   * @returns `{ ok: true }` tras mover y procesar los efectos.
   */
  moveToColumn: async (payload, { supabase }) => {
    const { id, columnId, movedBy } = payload as {
      id: string;
      columnId: number;
      movedBy?: number;
    };
    console.log(`[move] id=${id} columnId=${columnId} movedBy=${movedBy}`);
    const [colRes, reqRes] = await Promise.all([
      supabase
        .from("TBL_Board_Columns")
        .select("Board_Column_Name, Board_Column_Slug")
        .eq("Board_Column_ID", columnId)
        .single(),
      supabase
        .from("TBL_Requests")
        .select("Request_Finished_At, Request_Board_Column_ID")
        .eq("Request_ID", id)
        .single(),
    ]);
    const colData = colRes.data;
    const wasClosed = !!(reqRes.data as any)?.Request_Finished_At;
    const fromColumnId = (reqRes.data as any)?.Request_Board_Column_ID as
      | number
      | undefined;
    const {
      closing,
      reopening,
      update: updateData,
    } = await planColumnTransition(supabase, {
      requestId: id,
      targetColumnId: columnId,
      wasClosed,
      targetSlug: (colData as any)?.Board_Column_Slug ?? null,
    });

    // Nombre de la columna de origen para un log legible
    let fromColName = "otra columna";
    if (fromColumnId && fromColumnId !== columnId) {
      const { data: fromCol } = await supabase
        .from("TBL_Board_Columns")
        .select("Board_Column_Name")
        .eq("Board_Column_ID", fromColumnId)
        .single();
      fromColName = (fromCol as any)?.Board_Column_Name ?? fromColName;
    }

    const { error } = await supabase
      .from("TBL_Requests")
      .update(updateData)
      .eq("Request_ID", id);
    if (error) throw new Error(error.message);

    // ── Audit: movimiento + cierre/reapertura ──
    {
      const toColName = (colData as any)?.Board_Column_Name ?? "otra columna";
      const entries = [];
      if (fromColumnId !== columnId) {
        entries.push({
          requestId: id,
          changedBy: movedBy ?? null,
          action: "column_move" as const,
          field: "columna",
          oldValue: fromColName,
          newValue: toColName,
          metadata: { fromColumnId, toColumnId: columnId },
        });
      }
      if (closing)
        entries.push({
          requestId: id,
          changedBy: movedBy ?? null,
          action: "closed" as const,
          newValue: toColName,
        });
      if (reopening)
        entries.push({
          requestId: id,
          changedBy: movedBy ?? null,
          action: "reopened" as const,
          newValue: toColName,
        });
      await logHistory(supabase, entries);
    }

    // ── Sincronizar bug report vinculado ──────────────────────────────
    // Si este ticket nació de un bug report y acaba de cerrarse (o de
    // reabrirse), reflejarlo en TBL_Bug_Reports. El vínculo es
    // Linked_Request_ID; no dependemos del Form_Data para el match.
    if (closing || reopening) {
      try {
        const nextBugStatus = closing ? "cerrado" : "asignado";
        await supabase
          .from("TBL_Bug_Reports")
          .update({
            Status: nextBugStatus,
            Updated_At: new Date().toISOString(),
          })
          .eq("Linked_Request_ID", id);
      } catch (_bugSyncErr) {
        /* no bloquear el move */
      }
    }
    // ── /Sincronizar bug report ───────────────────────────────────────

    if (reopening && movedBy) {
      const colName = (colData as any)?.Board_Column_Name ?? "otra columna";
      const { data: moverData } = await supabase
        .from("TBL_Users")
        .select("User_Name")
        .eq("User_ID", movedBy)
        .single();
      const moverName =
        (moverData as any)?.User_Name ?? "Un miembro del equipo";
      const fechaLocal = new Date().toLocaleDateString("es-CO", {
        timeZone: "America/Bogota",
        day: "numeric",
        month: "long",
        year: "numeric",
      });
      await supabase.from("TBL_Comments").insert({
        Comment_Request_ID: id,
        Comment_User_ID: movedBy,
        Comment_Text: `Este ticket fue reabierto el ${fechaLocal} por ${moverName} al ser movido a la columna «${colName}». La evidencia de cierre registrada anteriormente se conserva como historial. Si este movimiento fue un error, coordiná con el responsable del ticket para gestionarlo correctamente.`,
        Comment_Created_At: new Date().toISOString(),
      });
    }

    // ── Evento de movimiento en segundo plano: in-app a participantes + correos
    //    de revisión del cliente / en progreso según la columna (ver notifyColumnMove).
    if (movedBy) {
      const { assigneeIds, requestedBy } = await getRequestParticipants(
        supabase,
        id,
      );
      dispatchEvent(
        "moveToColumn",
        notifyColumnMove(supabase, {
          requestId: id,
          columnId: Number(columnId),
          columnName:
            (colData as { Board_Column_Name: string } | null)
              ?.Board_Column_Name ?? "otra columna",
          movedBy,
          assigneeIds,
          requestedBy,
        }),
      );
    }

    // ── Ejecutar reglas columna_cambiada ──────────────────
    const movedColName = (colData as any)?.Board_Column_Name ?? "";
    if (movedColName) {
      try {
        const { data: colRules } = await supabase
          .from("TBL_Automation_Rules")
          .select(
            "Rule_ID, Rule_Name, Rule_Team_ID, Rule_Action, Rule_Action_Value, Rule_Exec_Count",
          )
          .eq("Rule_Is_Active", true)
          .eq("Rule_Trigger", "columna_cambiada")
          .eq("Rule_Trigger_Value", movedColName);

        if (colRules && (colRules as any[]).length > 0) {
          const { data: reqTeams } = await supabase
            .from("TBL_Request_Team")
            .select("Request_Team_ID")
            .eq("Request_Team_Request_ID", id);
          const reqTeamIds = ((reqTeams ?? []) as any[]).map(
            (t: any) => t.Request_Team_ID,
          );

          for (const rule of colRules as any[]) {
            const teamMatches =
              !rule.Rule_Team_ID || reqTeamIds.includes(rule.Rule_Team_ID);
            if (!teamMatches) continue;
            try {
              if (rule.Rule_Action === "asignar_resolutor") {
                const userId = parseInt(rule.Rule_Action_Value, 10);
                if (!isNaN(userId)) {
                  await supabase.from("TBL_Requests_Assignments").upsert(
                    {
                      Request_Assignment_ID: id,
                      Request_Assignment_User_ID: userId,
                      Request_Assignment_At: new Date().toISOString(),
                    },
                    {
                      onConflict:
                        "Request_Assignment_ID,Request_Assignment_User_ID",
                    },
                  );
                  dispatchEvent(
                    "rule:asignar_resolutor",
                    notifyAssignment(supabase, {
                      requestId: id,
                      userId,
                      actorId: null,
                      reason: `Fuiste asignado al ticket ${id} al mover a "${movedColName}".`,
                    }),
                  );
                }
              } else if (rule.Rule_Action === "asignar_prioridad") {
                const scoreMap: Record<string, number> = {
                  baja: 1,
                  media: 2,
                  alta: 4,
                  critica: 6,
                };
                const score = scoreMap[rule.Rule_Action_Value];
                if (score !== undefined) {
                  await supabase
                    .from("TBL_Requests")
                    .update({ Request_Score: score })
                    .eq("Request_ID", id);
                }
              } else if (rule.Rule_Action === "notificar_usuario") {
                let userIds: number[] = [];
                const val = rule.Rule_Action_Value as string;
                if (
                  val === "asignados" ||
                  val === "solicitante" ||
                  val === "todos"
                ) {
                  const { assigneeIds, requestedBy } =
                    await getRequestParticipants(supabase, id);
                  if (val === "asignados") userIds = assigneeIds;
                  else if (val === "solicitante")
                    userIds = requestedBy ? [requestedBy] : [];
                  else
                    userIds = [
                      ...new Set([
                        ...assigneeIds,
                        ...(requestedBy ? [requestedBy] : []),
                      ]),
                    ];
                } else {
                  const uid = parseInt(val, 10);
                  if (!isNaN(uid)) userIds = [uid];
                }
                if (userIds.length > 0) {
                  dispatchEvent(
                    "rule:notificar_usuario",
                    notifyEvent(supabase, {
                      eventKey: "automation",
                      requestId: id,
                      actorId: null,
                      inApp: {
                        userIds,
                        type: "column_move",
                        title: `Automatización: ${rule.Rule_Name}`,
                        body: `El ticket ${id} fue movido a "${movedColName}".`,
                      },
                    }),
                  );
                }
              }
              await supabase
                .from("TBL_Automation_Rules")
                .update({
                  Rule_Exec_Count: rule.Rule_Exec_Count + 1,
                  Rule_Last_Exec_At: new Date().toISOString(),
                })
                .eq("Rule_ID", rule.Rule_ID);
            } catch (_ruleErr) {
              /* no bloquear el move */
            }
          }
        }
      } catch (_autoErr) {
        /* no bloquear el move */
      }
    }
    return { ok: true };
  },

  /**
   * Actualiza una solicitud (campos escalares, `formData` y relaciones) con auditoría.
   *
   * Captura el estado previo de los escalares y del `formData` siempre, y el de
   * las relaciones (labels, sprint, equipos) solo cuando el patch las incluye.
   * Aplica los cambios: los escalares en un update parcial (solo campos
   * presentes, con el progreso acotado a 0–100), y las relaciones con estrategia
   * delete-all + insert. Al final registra en auditoría el diff por campo
   * (`diffFields`) y el diff del `formData` (`diffFormData`).
   *
   * @param payload - `{ id, updatedBy?, ...campos y relaciones a actualizar }`.
   * @returns `{ ok: true }` tras aplicar los cambios y auditar.
   */
  updateRequest: async (payload, { supabase }) => {
    const { id, updatedBy, ...patch } = payload as {
      id: string;
      updatedBy?: number | null;
      titulo?: string;
      descripcion?: string;
      score?: number;
      progreso?: number;
      estimatedHours?: number | null;
      loggedHours?: number | null;
      equipoIds?: number[];
      labelIds?: number[];
      sprintId?: number | null;
      formData?: Record<string, unknown>;
    };
    const actor = updatedBy ?? null;

    // ── Estado previo (scalars + form_data) para el diff ──
    const { data: beforeRow } = await supabase
      .from("TBL_Requests")
      .select(
        "Request_Title, Request_Description, Request_Score, Request_Progress, Request_Estimated_Hours, Request_Logged_Hours, Request_Form_Data",
      )
      .eq("Request_ID", id)
      .single();

    // ── Estado previo de relaciones, solo si el patch las toca ──
    let beforeLabelIds: number[] | undefined;
    let beforeSprintId: number | null | undefined;
    let beforeEquipoIds: number[] | undefined;
    if (patch.labelIds !== undefined) {
      const { data } = await supabase
        .from("TBL_Request_Labels")
        .select("Request_Labels_Label_ID")
        .eq("Request_Labels_Request_ID", id);
      beforeLabelIds = ((data ?? []) as any[]).map(
        (r) => r.Request_Labels_Label_ID,
      );
    }
    if (patch.sprintId !== undefined) {
      const { data } = await supabase
        .from("TBL_Request_Sprint")
        .select("Request_Sprint_ID")
        .eq("Request_Sprint_Request_ID", id)
        .maybeSingle();
      beforeSprintId = (data as any)?.Request_Sprint_ID ?? null;
    }
    if (patch.equipoIds !== undefined) {
      const { data } = await supabase
        .from("TBL_Request_Team")
        .select("Request_Team_ID")
        .eq("Request_Team_Request_ID", id);
      beforeEquipoIds = ((data ?? []) as any[]).map((r) => r.Request_Team_ID);
    }

    const scalarUpdate: Record<string, unknown> = {};
    if (patch.titulo !== undefined)
      scalarUpdate["Request_Title"] = patch.titulo;
    if (patch.descripcion !== undefined)
      scalarUpdate["Request_Description"] = patch.descripcion;
    if (patch.score !== undefined) scalarUpdate["Request_Score"] = patch.score;
    if (patch.progreso !== undefined)
      scalarUpdate["Request_Progress"] = Math.min(
        100,
        Math.max(0, patch.progreso),
      );
    if (patch.estimatedHours !== undefined)
      scalarUpdate["Request_Estimated_Hours"] = patch.estimatedHours;
    if (patch.loggedHours !== undefined)
      scalarUpdate["Request_Logged_Hours"] = patch.loggedHours;
    if (patch.formData !== undefined)
      scalarUpdate["Request_Form_Data"] = patch.formData;
    if (Object.keys(scalarUpdate).length > 0) {
      const { error } = await supabase
        .from("TBL_Requests")
        .update(scalarUpdate)
        .eq("Request_ID", id);
      if (error) throw new Error(error.message);
    }
    if (patch.equipoIds !== undefined) {
      await supabase
        .from("TBL_Request_Team")
        .delete()
        .eq("Request_Team_Request_ID", id);
      if (patch.equipoIds.length > 0)
        await supabase.from("TBL_Request_Team").insert(
          patch.equipoIds.map((tid) => ({
            Request_Team_Request_ID: id,
            Request_Team_ID: tid,
          })),
        );
    }
    if (patch.labelIds !== undefined) {
      await supabase
        .from("TBL_Request_Labels")
        .delete()
        .eq("Request_Labels_Request_ID", id);
      if (patch.labelIds.length > 0)
        await supabase.from("TBL_Request_Labels").insert(
          patch.labelIds.map((lid) => ({
            Request_Labels_Request_ID: id,
            Request_Labels_Label_ID: lid,
          })),
        );
    }
    if (patch.sprintId !== undefined) {
      await supabase
        .from("TBL_Request_Sprint")
        .delete()
        .eq("Request_Sprint_Request_ID", id);
      if (patch.sprintId !== null)
        await supabase.from("TBL_Request_Sprint").insert({
          Request_Sprint_Request_ID: id,
          Request_Sprint_ID: patch.sprintId,
        });
    }

    // ── Audit: diff por campo ──
    {
      const before: Record<string, unknown> = {
        titulo: (beforeRow as any)?.Request_Title,
        descripcion: (beforeRow as any)?.Request_Description,
        score: (beforeRow as any)?.Request_Score,
        progreso: (beforeRow as any)?.Request_Progress,
        estimatedHours: (beforeRow as any)?.Request_Estimated_Hours,
        loggedHours: (beforeRow as any)?.Request_Logged_Hours,
        labelIds: beforeLabelIds,
        sprintId: beforeSprintId,
        equipoIds: beforeEquipoIds,
      };
      const entries = [
        ...diffFields(id, actor, before, patch),
        ...diffFormData(
          id,
          actor,
          (beforeRow as any)?.Request_Form_Data,
          patch.formData,
        ),
      ];
      await logHistory(supabase, entries);
    }

    return { ok: true };
  },

  /**
   * Reemplaza el conjunto de sub-equipos asignados a una solicitud.
   *
   * Estrategia delete-all + insert sobre `TBL_Request_Sub_Team`.
   *
   * @param payload - `{ id, subTeamIds }`.
   * @returns `{ ok: true }` tras reemplazar los sub-equipos.
   */
  updateRequestSubTeams: async (payload, { supabase }) => {
    const { id, subTeamIds } = payload as { id: string; subTeamIds: number[] };
    await supabase
      .from("TBL_Request_Sub_Team")
      .delete()
      .eq("Request_Sub_Team_Request_ID", id);
    if (subTeamIds.length > 0) {
      const { error } = await supabase.from("TBL_Request_Sub_Team").insert(
        subTeamIds.map((sid) => ({
          Request_Sub_Team_Request_ID: id,
          Request_Sub_Team_ID: sid,
        })),
      );
      if (error) throw new Error(error.message);
    }
    return { ok: true };
  },

  /**
   * Elimina una solicitud y todas sus filas relacionadas.
   *
   * Borra en paralelo los vínculos (equipos, labels, sprint, asignaciones,
   * sub-equipos, criterios de aceptación y feedback del cliente) y luego la
   * solicitud en sí.
   *
   * @param payload - `{ id }`.
   * @returns `{ ok: true }` tras eliminar la solicitud y sus dependencias.
   */
  deleteRequest: async (payload, { supabase }) => {
    const { id } = payload as { id: string };
    await Promise.all([
      supabase
        .from("TBL_Request_Team")
        .delete()
        .eq("Request_Team_Request_ID", id),
      supabase
        .from("TBL_Request_Labels")
        .delete()
        .eq("Request_Labels_Request_ID", id),
      supabase
        .from("TBL_Request_Sprint")
        .delete()
        .eq("Request_Sprint_Request_ID", id),
      supabase
        .from("TBL_Requests_Assignments")
        .delete()
        .eq("Request_Assignment_ID", id),
      supabase
        .from("TBL_Request_Sub_Team")
        .delete()
        .eq("Request_Sub_Team_Request_ID", id),
      supabase.from("TBL_Acceptance_Criteria").delete().eq("Request_ID", id),
      supabase.from("TBL_Client_Feedback").delete().eq("Request_ID", id),
    ]);
    const { error } = await supabase
      .from("TBL_Requests")
      .delete()
      .eq("Request_ID", id);
    if (error) throw new Error(error.message);
    return { ok: true };
  },

  /**
   * Lista las sub-solicitudes (hijas) de una solicitud padre.
   *
   * @param payload - `{ parentId }`.
   * @returns Las solicitudes hijas ordenadas por fecha de creación ascendente.
   */
  fetchChildRequests: async (payload, { supabase }) => {
    const { parentId } = payload as { parentId: string };
    const { data, error } = await supabase
      .from("TBL_Requests")
      .select(BASE_SELECT)
      .eq("Request_Parent_ID", parentId)
      .order("Request_Created_At", { ascending: true });
    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Lista las solicitudes asignadas a un usuario en un board.
   *
   * Resuelve primero los `Request_ID` desde las asignaciones del usuario y luego
   * hidrata las que pertenezcan al board.
   *
   * @param payload - `{ userId, boardId }`.
   * @returns Solicitudes asignadas al usuario, con resumen de criterios.
   */
  fetchByAssignedTo: async (payload, { supabase }) => {
    const { userId, boardId } = payload as { userId: number; boardId: number };
    const { data: links, error: linksErr } = await supabase
      .from("TBL_Requests_Assignments")
      .select("Request_Assignment_ID")
      .eq("Request_Assignment_User_ID", userId);
    if (linksErr) throw new Error(linksErr.message);
    const ids = (links as { Request_Assignment_ID: string }[]).map(
      (l) => l.Request_Assignment_ID,
    );
    if (ids.length === 0) return [];
    const { data, error } = await supabase
      .from("TBL_Requests")
      .select(BASE_SELECT)
      .in("Request_ID", ids)
      .eq("Request_Board_ID", boardId)
      .order("Request_Created_At", { ascending: false });
    if (error) throw new Error(error.message);
    return attachCriteriaSummary(data as Record<string, unknown>[], supabase);
  },

  /**
   * Lista las solicitudes en las que un usuario es participante, en un board.
   *
   * @param payload - `{ userId, boardId }`.
   * @returns Solicitudes donde el usuario participa, con resumen de criterios.
   */
  fetchByParticipant: async (payload, { supabase }) => {
    const { userId, boardId } = payload as { userId: number; boardId: number };
    const { data: links, error: linksErr } = await supabase
      .from("TBL_Request_Participants")
      .select("Request_ID")
      .eq("User_ID", userId);
    if (linksErr) throw new Error(linksErr.message);
    const ids = (links as { Request_ID: string }[]).map((l) => l.Request_ID);
    if (ids.length === 0) return [];
    const { data, error } = await supabase
      .from("TBL_Requests")
      .select(BASE_SELECT)
      .in("Request_ID", ids)
      .eq("Request_Board_ID", boardId)
      .order("Request_Created_At", { ascending: false });
    if (error) throw new Error(error.message);
    return attachCriteriaSummary(data as Record<string, unknown>[], supabase);
  },

  /**
   * Cuenta las solicitudes en historial de un equipo (por código).
   *
   * @param payload - `{ boardId, teamCode }`.
   * @returns `{ total }` — cantidad de tickets en la columna de historial.
   */
  fetchTeamHistorialCount: async (payload, { supabase }) => {
    const { boardId, teamCode } = payload as {
      boardId: number;
      teamCode: string;
    };
    const { data: teamData, error: teamErr } = await supabase
      .from("TBL_Board_Teams")
      .select("Board_Team_ID")
      .eq("Board_Team_Code", teamCode)
      .single();
    if (teamErr) throw new Error(teamErr.message);
    const { data: links, error: linksErr } = await supabase
      .from("TBL_Request_Team")
      .select("Request_Team_Request_ID")
      .eq("Request_Team_ID", teamData.Board_Team_ID);
    if (linksErr) throw new Error(linksErr.message);
    const ids = (links as { Request_Team_Request_ID: string }[]).map(
      (l) => l.Request_Team_Request_ID,
    );
    if (ids.length === 0) return { total: 0 };
    const { count, error } = await supabase
      .from("TBL_Requests")
      .select("Request_ID", { count: "exact", head: true })
      .in("Request_ID", ids)
      .eq("Request_Board_ID", boardId)
      .eq("Request_Board_Column_ID", HISTORIAL_COLUMN_ID);
    if (error) throw new Error(error.message);
    return { total: count ?? 0 };
  },

  /**
   * Trae una página del historial de un equipo con paginación por cursor.
   *
   * Usa un cursor compuesto `(Request_Created_At, Request_ID)` descendente para
   * paginar sin offset. El `.in()` se procesa con `chunkedIn` para evitar el
   * overflow de URL en boards grandes; cada tanda aplica el mismo cursor y
   * límite, y luego el conjunto se reordena globalmente y se recorta una sola vez.
   *
   * @param payload - `{ boardId, teamCode, cursorCreatedAt, cursorId }`.
   * @returns La página de historial, con resumen de criterios.
   */
  fetchTeamHistorialPage: async (payload, { supabase }) => {
    const { boardId, teamCode, cursorCreatedAt, cursorId } = payload as {
      boardId: number;
      teamCode: string;
      cursorCreatedAt: string;
      cursorId: string;
    };
    const { data: teamData, error: teamErr } = await supabase
      .from("TBL_Board_Teams")
      .select("Board_Team_ID")
      .eq("Board_Team_Code", teamCode)
      .single();
    if (teamErr) throw new Error(teamErr.message);
    const { data: links, error: linksErr } = await supabase
      .from("TBL_Request_Team")
      .select("Request_Team_Request_ID")
      .eq("Request_Team_ID", teamData.Board_Team_ID);
    if (linksErr) throw new Error(linksErr.message);
    const ids = (links as { Request_Team_Request_ID: string }[]).map(
      (l) => l.Request_Team_Request_ID,
    );
    if (ids.length === 0) return [];

    // Chunking del .in() para evitar overflow de la URL con boards grandes.
    // Cada tanda aplica el mismo cursor/orden y pide hasta el límite; luego se
    // combinan, se reordena globalmente y se recorta al límite una sola vez.
    const raw = await chunkedIn(supabase, ids, (slice) =>
      supabase
        .from("TBL_Requests")
        .select(BASE_SELECT_LIGHT)
        .in("Request_ID", slice)
        .eq("Request_Board_ID", boardId)
        .eq("Request_Board_Column_ID", HISTORIAL_COLUMN_ID)
        .or(
          `Request_Created_At.lt.${cursorCreatedAt},and(Request_Created_At.eq.${cursorCreatedAt},Request_ID.lt.${cursorId})`,
        )
        .order("Request_Created_At", { ascending: false })
        .order("Request_ID", { ascending: false })
        .limit(HISTORIAL_INITIAL_LIMIT),
    );
    raw.sort((a: any, b: any) => {
      const ca = String(a.Request_Created_At ?? "");
      const cb = String(b.Request_Created_At ?? "");
      if (ca !== cb) return ca > cb ? -1 : 1; // Created_At desc
      return String(a.Request_ID) > String(b.Request_ID) ? -1 : 1; // Request_ID desc
    });
    const page = raw.slice(0, HISTORIAL_INITIAL_LIMIT);
    return attachCriteriaSummary(page as Record<string, unknown>[], supabase);
  },

  /**
   * Busca solicitudes por título o ID dentro de un equipo.
   *
   * Requiere al menos 2 caracteres. Escapa los caracteres especiales de
   * PostgREST (`%_,()`) antes de armar el `ilike`, y limita a 30 resultados.
   *
   * @param payload - `{ boardId, teamCode, query }`.
   * @returns Hasta 30 coincidencias, con resumen de criterios; `[]` si la query es muy corta.
   */
  searchRequests: async (payload, { supabase }) => {
    const { boardId, teamCode, query } = payload as {
      boardId: number;
      teamCode: string;
      query: string;
    };
    const q = (query ?? "").trim();
    if (q.length < 2) return [];

    // Filtro por equipo con join !inner en vez de `.in('Request_ID', ids)`: con
    // equipos grandes la lista de IDs reventaba la URL de PostgREST (error
    // HTTP/2). Alias 'team_filter' distinto del 'teams' de BASE_SELECT_LIGHT
    // para no recortar los equipos que se devuelven (mismo patrón que
    // fetchByTeamCode del frontend).
    const teamFilter = `team_filter:TBL_Request_Team!inner( bt:TBL_Board_Teams!inner(Board_Team_Code) )`;
    const escaped = q.replace(/[%_,()]/g, (m) => `\\${m}`);
    const { data, error } = await supabase
      .from("TBL_Requests")
      .select(`${BASE_SELECT_LIGHT}, ${teamFilter}`)
      .eq("Request_Board_ID", boardId)
      .eq("team_filter.bt.Board_Team_Code", teamCode)
      .or(`Request_Title.ilike.%${escaped}%,Request_ID.ilike.%${escaped}%`)
      .order("Request_Created_At", { ascending: false })
      .limit(30);
    if (error) throw new Error(error.message);
    // El alias solo sirve para filtrar; no se expone en la respuesta.
    const rows = ((data ?? []) as unknown as Record<string, unknown>[]).map(
      ({ team_filter: _tf, ...row }) => row,
    );
    return attachCriteriaSummary(rows, supabase);
  },

  /**
   * Trae todas las solicitudes de un board para estadísticas, paginando internamente.
   *
   * Recorre el board en tandas de 500 filas (`range`) hasta agotarlo, usando el
   * select liviano de stats. Loguea el tamaño de cada tanda y el total.
   *
   * @param payload - `{ boardId }`.
   * @returns Todas las filas del board con `STATS_SELECT`.
   */
  fetchAllByBoardStats: async (payload, { supabase }) => {
    const { boardId } = payload as { boardId: number };
    const PAGE = 500;
    let from = 0;
    const all: Record<string, unknown>[] = [];
    for (;;) {
      const { data, error } = await supabase
        .from("TBL_Requests")
        .select(STATS_SELECT)
        .eq("Request_Board_ID", boardId)
        .order("Request_ID", { ascending: false })
        .range(from, from + PAGE - 1);
      if (error) {
        console.error("[stats] error en tanda from=" + from, error.message);
        throw new Error(error.message);
      }
      const batch = (data ?? []) as Record<string, unknown>[];
      console.log(
        "[stats] tanda from=" + from + " trajo " + batch.length + " filas",
      );
      all.push(...batch);
      if (batch.length < PAGE) break;
      from += PAGE;
    }
    console.log("[stats] TOTAL devuelto: " + all.length);
    return all;
  },

  /**
   * Filtra solicitudes vía la RPC `filter_requests` y las hidrata.
   *
   * Delega el filtrado complejo (AST de condiciones) a la función PostgreSQL
   * `filter_requests`, que devuelve los IDs ordenados por `Request_ID` DESC más
   * metadata (total, conteos por columna, cursor siguiente). Luego hidrata esos
   * IDs con `BASE_SELECT` vía `chunkedIn` y **reordena** el resultado según la
   * secuencia original de la RPC (el chunking rompe el orden).
   *
   * @param payload - `{ boardId, teamCode, ast, limit?, cursorId? }`.
   * @returns `{ rows, totalCount, perColumnCounts, nextCursor }`.
   */
  filterRequests: async (payload, { supabase }) => {
    const { boardId, teamCode, ast, limit, cursorId } = payload as {
      boardId: number;
      teamCode: string | null;
      ast: Record<string, unknown>;
      limit?: number;
      cursorId?: string | null;
    };

    const { data: rpcData, error: rpcErr } = await supabase.rpc(
      "filter_requests",
      {
        p_board_id: boardId,
        p_team_code: teamCode ?? null,
        p_ast: ast,
        p_limit: limit ?? 300,
        p_cursor_id: cursorId ?? null,
      },
    );
    if (rpcErr) throw new Error(rpcErr.message);

    const result = (rpcData ?? {}) as {
      ids?: string[];
      total_count?: number;
      per_column_counts?: Record<string, number>;
      next_cursor?: string | null;
    };
    const ids = result.ids ?? [];

    // Sin coincidencias → devolvemos shape vacío pero con metadata
    if (ids.length === 0) {
      return {
        rows: [],
        totalCount: result.total_count ?? 0,
        perColumnCounts: result.per_column_counts ?? {},
        nextCursor: result.next_cursor ?? null,
      };
    }

    // Hidratación con BASE_SELECT vía chunkedIn (mismo patrón que fetchByTeamCode)
    const rows = await chunkedIn(supabase, ids, (slice) =>
      supabase.from("TBL_Requests").select(BASE_SELECT).in("Request_ID", slice),
    );

    // La RPC ya ordenó por Request_ID DESC; el chunking rompe ese orden,
    // así que reordenamos según la secuencia de ids que devolvió la RPC.
    const orderMap = new Map(ids.map((id, i) => [id, i]));
    rows.sort(
      (a: any, b: any) =>
        (orderMap.get(a.Request_ID) ?? 0) - (orderMap.get(b.Request_ID) ?? 0),
    );

    const withCriteria = await attachCriteriaSummary(
      rows as Record<string, unknown>[],
      supabase,
    );

    return {
      rows: withCriteria,
      totalCount: result.total_count ?? 0,
      perColumnCounts: result.per_column_counts ?? {},
      nextCursor: result.next_cursor ?? null,
    };
  },
};
