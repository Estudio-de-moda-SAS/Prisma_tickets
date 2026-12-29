import type { ActionHandler } from "../shared/types.ts";
// @ts-ignore
import {
  createTicketMaintenance,
  fetchAssetsByEmail,
  isSnipeItConfigured,
} from "../lib/snipeit.ts";

export type MySnipeAssetsResult = {
  available: boolean;
  assets: Awaited<ReturnType<typeof fetchAssetsByEmail>>;
};

export const snipeItHandlers: Record<string, ActionHandler> = {
  getMySnipeAssets: async (
    _payload,
    { auth },
  ): Promise<MySnipeAssetsResult> => {
    if (!isSnipeItConfigured() || !auth?.email)
      return { available: false, assets: [] };
    try {
      return { available: true, assets: await fetchAssetsByEmail(auth.email) };
    } catch (err) {
      console.error("[snipeit] getMySnipeAssets:", (err as Error).message);
      return { available: false, assets: [] };
    }
  },
  linkSolviTicketAssets: async (payload, { supabase, auth }) => {
    const p = (payload ?? {}) as {
      ticketId?: number;
      snipeAssetIds?: number[];
    };
    const ticketId = Number(p.ticketId);
    const requested = [
      ...new Set((p.snipeAssetIds ?? []).filter(Number.isInteger)),
    ];
    if (!Number.isInteger(ticketId) || requested.length === 0)
      return { linked: 0 };
    if (!isSnipeItConfigured() || !auth?.email) return { linked: 0 };

    const { data: ticket, error } = await supabase
      .from("TBL_Ticket_Solvi")
      .select(
        "ticket_solvi_id, ticket_solvi_titulo, ticket_solvi_correo_solicitante, ticket_solvi_snipe_assets",
      )
      .eq("ticket_solvi_id", ticketId)
      .maybeSingle();
    if (error || !ticket) throw new Error("Ticket no encontrado.");

    // Solo quien creó el ticket puede vincularle equipos.
    const owner = (ticket.ticket_solvi_correo_solicitante ?? "")
      .trim()
      .toLowerCase();
    if (owner !== auth.email)
      throw new Error("Solo quien creó el ticket puede vincular equipos.");

    // Si ya tiene equipos, no se repite (evita mantenimientos duplicados).
    if (
      Array.isArray(ticket.ticket_solvi_snipe_assets) &&
      ticket.ticket_solvi_snipe_assets.length > 0
    ) {
      return { linked: 0 };
    }

    try {
      const owned = (await fetchAssetsByEmail(auth.email)).filter((a) =>
        requested.includes(a.id),
      );
      const appUrl = Deno.env.get("MAIL_APP_URL");
      const ticketUrl = appUrl
        ? `${appUrl}/integracion/solvi/tickets/${ticketId}`
        : null;

      const links = await Promise.all(
        owned.map(async (a) => {
          let maintenanceId: number | null = null;
          try {
            maintenanceId = await createTicketMaintenance({
              assetId: a.id,
              requestId: String(ticketId),
              title: ticket.ticket_solvi_titulo ?? "",
              ticketUrl,
              prefix: "Ticket Listo",
            });
          } catch (mErr) {
            console.error(
              "[snipeit] mantenimiento Listo:",
              a.id,
              (mErr as Error).message,
            );
          }
          // label y serial se guardan para que soporte los vea sin entrar a Snipe-IT.
          return {
            assetId: a.id,
            assetTag: a.assetTag,
            label: a.label,
            serial: a.serial,
            maintenanceId,
          };
        }),
      );

      if (links.length > 0) {
        const { error: upErr } = await supabase
          .from("TBL_Ticket_Solvi")
          .update({ ticket_solvi_snipe_assets: links })
          .eq("ticket_solvi_id", ticketId);
        if (upErr)
          console.error("[snipeit] ticket_solvi_snipe_assets:", upErr.message);
      }
      return { linked: links.length };
    } catch (err) {
      console.error("[snipeit] linkSolviTicketAssets:", (err as Error).message);
      return { linked: 0 };
    }
  },
};
