export const tiendasPrefix: string[] = [
  'broken',
  'pilatos',
  'chopper',
  'mfg',
  'kipling',
  'diesel',
  'superdry',
  'new balance',
  'replay',
  'smart sale'
]

export type Origen = 'Administrativo' | 'Tienda'

const normalizar = (s?: string) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // quita tildes
    .trim()
    .toLocaleLowerCase();

export function origenDe(solicitante?: string): Origen {
  const nombre = normalizar(solicitante);
  return tiendasPrefix.some((p) => nombre.startsWith(p)) ? "Tienda" : "Administrativo";
}