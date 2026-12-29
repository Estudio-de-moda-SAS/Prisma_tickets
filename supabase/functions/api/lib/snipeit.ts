// @ts-ignore
import {
  SNIPEIT_URL,
  SNIPEIT_TOKEN,
  SNIPEIT_MAINTENANCE_TYPE_ID,
} from "../config.ts";

const REQUEST_TIMEOUT_MS = 8000;

export type SnipeAsset = {
  id: number;

  assetTag: string;

  name: string | null;
  serial: string | null;
  model: string | null;
  manufacturer: string | null;
  category: string | null;

  label: string;
};

/** Indica si la integración tiene URL y token configurados. */
export function isSnipeItConfigured(): boolean {
  return SNIPEIT_URL !== "" && SNIPEIT_TOKEN !== "";
}
/** Hace un GET a la API de Snipe-IT y devuelve el JSON, o lanza un error legible. */
async function snipeGet<T>(path: string): Promise<T> {
  const res = await fetch(`${SNIPEIT_URL}/api/v1${path}`, {
    headers: {
      Authorization: `Bearer ${SNIPEIT_TOKEN}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return parseSnipeResponse<T>(res, `GET ${path}`);
}

/** Hace un POST a la API de Snipe-IT y devuelve el JSON, o lanza un error legible. */
async function snipePost<T>(
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(`${SNIPEIT_URL}/api/v1${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${SNIPEIT_TOKEN}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return parseSnipeResponse<T>(res, `POST ${path}`);
}

/** Valida la respuesta de Snipe-IT (HTTP, JSON y `status: "error"`). */
async function parseSnipeResponse<T>(res: Response, what: string): Promise<T> {
  const text = await res.text();
  if (!res.ok) throw new Error(`[Snipe-IT] ${what} → HTTP ${res.status}`);

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`[Snipe-IT] ${what} → respuesta no es JSON`);
  }

  const parsed = json as { status?: string; messages?: unknown };
  if (parsed.status === "error") {
    throw new Error(
      `[Snipe-IT] ${what} → ${JSON.stringify(parsed.messages ?? "error")}`,
    );
  }
  return json as T;
}

type RawNamed = { name?: string | null } | null | undefined;

type RawAsset = {
  id: number;
  asset_tag?: string | null;
  name?: string | null;
  serial?: string | null;
  model?: RawNamed;
  manufacturer?: RawNamed;
  category?: RawNamed;
};

function normalizeAsset(raw: RawAsset): SnipeAsset {
  const clean = (v: string | null | undefined) =>
    v && v.trim() !== "" ? v.trim() : null;
  const name = clean(raw.name);
  const model = clean(raw.model?.name);
  const manufacturer = clean(raw.manufacturer?.name);
  const category = clean(raw.category?.name);
  const assetTag = clean(raw.asset_tag) ?? `#${raw.id}`;

  const head = name ?? category;
  const body = [manufacturer, model].filter(Boolean).join(" ");
  const desc = [head, body].filter(Boolean).join(" · ");
  const label = desc ? `${desc} — ${assetTag}` : assetTag;

  return {
    id: raw.id,
    assetTag,
    name,
    serial: clean(raw.serial),
    model,
    manufacturer,
    category,
    label,
  };
}

export async function fetchAssetsByEmail(email: string): Promise<SnipeAsset[]> {
  const target = email.trim().toLowerCase();
  const users = await snipeGet<{
    rows?: { id: number; email?: string | null }[];
  }>(`/users?email=${encodeURIComponent(target)}&limit=5`);
  const matches = (users.rows ?? []).filter(
    (u) => (u.email ?? "").trim().toLowerCase() === target,
  );
  if (matches.length !== 1) return [];

  const assets = await snipeGet<{ rows?: RawAsset[] }>(
    `/users/${matches[0].id}/assets`,
  );
  return (assets.rows ?? []).map(normalizeAsset);
}

export async function createTicketMaintenance(args: {
  assetId: number;
  requestId: string;
  title: string;
  ticketUrl: string | null;
  prefix?: string;
}): Promise<number | null> {
  // Fecha de hoy en Colombia (YYYY-MM-DD), no en UTC.
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
  }).format(new Date());
  const title =
    args.title.length > 120 ? `${args.title.slice(0, 117)}...` : args.title;

  const res = await snipePost<{ payload?: { id?: number } }>("/maintenances", {
    asset_id: args.assetId,
    maintenance_type_id: SNIPEIT_MAINTENANCE_TYPE_ID,
    name: `${args.prefix ?? "Ticket PRISMA"} #${args.requestId}: ${title}`,
    start_date: today,
    notes: args.ticketUrl ? `Ver ticket: ${args.ticketUrl}` : null,
  });
  return res.payload?.id ?? null;
}
