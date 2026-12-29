// src/features/requests/types.ts

/* ============================================================
   Equipos disponibles
   ============================================================ */
export type Equipo = string;

export const EQUIPOS: Record<string, string> = {
  desarrollo: 'Desarrollo & UX',
  crm:        'CRM',
  sistemas:   'Sistemas de Información',
  analisis:   'Ciencia de Datos',
  solvi:      'SOLVI',
};

/* ============================================================
   Columnas Kanban
   ============================================================ */
export type KanbanColumna = string;

export const KANBAN_COLUMNAS: Record<KanbanColumna, string> = {
  sin_categorizar:  'Sin Categorizar',
  icebox:           'Icebox',
  backlog:          'Backlog',
  todo:             'To Do',
  en_progreso:      'En Progreso',
  en_revision_qas:  'En Revisión QAS',
  cliente_review:   'Cliente Review',
  ready_to_deploy:  'Ready to Deploy',
  hecho:            'Hecho',
  historial:        'Historial',
};

export const COLUMNAS_BOARD: KanbanColumna[] = [
  'icebox',
  'backlog',
  'todo',
  'en_progreso',
  'en_revision_qas',
  'cliente_review',
  'ready_to_deploy',
  'hecho',
  'historial',
];

/**
 * Columnas que requieren evidencia de cierre al mover una tarjeta a ellas.
 * NOTA: solo en_revision_qas pide evidencia. Las columnas posteriores
 * (cliente_review, ready_to_deploy, hecho, historial) ya tienen closure
 * existente y no deben pedirla de nuevo.
 */
export const COLUMNAS_CIERRE = new Set<KanbanColumna>([
  'en_revision_qas',
  'cliente_review',
  'ready_to_deploy',
  'hecho',
  'historial',
] as KanbanColumna[]);

/**
 * Columnas que se consideran "finalizadas" (ticket cerrado).
 * isCerrada en el frontend se deriva de la columna, no de fechaCierre.
 */
export const COLUMNAS_FINALES = new Set<KanbanColumna>([
  'hecho',
  'historial',
]);

/* ============================================================
   Prioridades
   ============================================================ */
export type Prioridad = 'baja' | 'media' | 'alta' | 'critica';

export const PRIORIDADES: Record<Prioridad, string> = {
  baja:    'Baja',
  media:   'Media',
  alta:    'Alta',
  critica: 'Crítica',
};

export const SCORE_TO_PRIORIDAD: Record<number, Prioridad> = {
  1: 'baja',
  2: 'media',
  4: 'alta',
  6: 'critica',
};

export const PRIORIDAD_TO_SCORE: Record<Prioridad, number> = {
  baja:    1,
  media:   2,
  alta:    4,
  critica: 6,
};

/* ============================================================
   Cierre — adjunto individual
   ============================================================ */
export type ClosureAttachment = {
  attachmentId: number;
  storagePath:  string;
  fileName:     string;
  mimeType:     string;
  fileSize:     number;
  createdAt:    string;
  signedUrl:    string | null;
};

/* ============================================================
   Cierre
   ============================================================ */
export type CierreInfo = {
  closureId:      number;
  closureNote:    string;
  closureType?:   'new' | 'reuse' | 'skip';   // ← NUEVO
  closedAt:       string;
  closedBy: { userId: number; userName: string };
  attachments:    ClosureAttachment[];
  attachmentUrl:  string | null;
  attachmentName: string | null;
  attachmentMime: string | null;
};
/* ============================================================
   Feedback del cliente (Cliente Review)
   ============================================================ */
export type ClientFeedbackDecision = 'approved' | 'rejected';

export type ClientFeedback = {
  feedbackId:   number;
  requestId:    string;
  submittedBy:  number;
  submitterName: string;
  decision:     ClientFeedbackDecision;
  feedbackNote: string | null;
  submittedAt:  string;
};

/* ============================================================
   Assignee
   ============================================================ */
export type RequestAssignee = {
  userId:     number;
  userName:   string;
  userEmail:  string;
  avatarUrl:  string;
  assignedAt: string;
};

/* ============================================================
   Label
   ============================================================ */
export type RequestLabel = {
  labelId: number;
  nombre:  string;
  color:   string;
  icon:    string;
};

/* ============================================================
   Template
   ============================================================ */
export type RequestTemplate = {
  templateId:  number;
  nombre:      string;
  descripcion: string;
};

/* ============================================================
   Campos extra por tipo de template
   ============================================================ */
export type RequestExtraFields =
  | { templateType: 'crm';     storeName: string }
  | { templateType: 'default' };

/* ============================================================
   Modelo principal — Request
   ============================================================ */
export type Request = {
  // ── Identidad ──────────────────────────────────────────────
  id:           string;
  templateId:   number;

  // ── Jerarquía ──────────────────────────────────────────────
  parentId:     string | null;

  // ── Contenido ──────────────────────────────────────────────
  titulo:       string;
  descripcion:  string;

  // ── Estado del board ───────────────────────────────────────
  columna:      KanbanColumna;
  columnId:     number;

  // ── Prioridad / puntaje ────────────────────────────────────
  prioridad:    Prioridad;
  score:        number;

  // ── Progreso ───────────────────────────────────────────────
  progreso:     number;

  // ── Personas ───────────────────────────────────────────────
  solicitante:     string;
  solicitanteId:   number;
  requesterTeamId: number | null;
  requesterTeamName: string | null;
  assignees:       RequestAssignee[];

  // ── Relaciones de board ────────────────────────────────────
  equipo:       Equipo[];
  equipoIds:    number[];
  boardTeamId:  number | null;

  // ── Sub-equipos ────────────────────────────────────────────
  subTeamIds:   number[];
  subTeamNames: string[];

  // ── Labels ─────────────────────────────────────────────────
  categoria:    string[];
  labelIds:     number[];

  // ── Sprint ─────────────────────────────────────────────────
  sprintId:     number | null;
  sprintName:   string | null;

  // ── Fechas ─────────────────────────────────────────────────
  fechaApertura: string;
  fechaCierre:   string | null;

  // ── Tiempo estimado ────────────────────────────────────────
  estimatedHours: number | null;
  loggedHours:    number | null;

  // ── Confidencialidad ───────────────────────────────────────
  isConfidential: boolean;

  // ── Legacy (solicitudes migradas) ──────────────────────────
  isLegacy:        boolean;
  legacyRequester: string | null;
  // ── Campos extra del template ──────────────────────────────
  extraFields:        RequestExtraFields | null;
  formData:           Record<string, unknown>;
  templateFormSchema: unknown[];
  templateSchemaSnapshot: unknown[];
  // ── Hijos ──────────────────────────────────────────────────
  childCount?:  number;

  // ── Resumen de criterios de aceptación ─────────────────────
  criteriaSummary?: {
    total:    number;
    accepted: number;
    rejected: number;
  } | null;

  // ── Cierre ─────────────────────────────────────────────────
cierreInfo?:     CierreInfo | null;
  cierreHistorial?: CierreInfo[];
  // ── Feedback del cliente ───────────────────────────────────
  clientFeedback?: ClientFeedback | null;
};

/* ============================================================
   Payloads
   ============================================================ */
export type CrearRequestPayload = {
  boardId:             number;
  columnId:            number;
  requestedBy:         number;
  templateId:          number;
  titulo:              string;
  descripcion:         string;
  prioridad:           Prioridad;
  equipoIds:           number[];
  subTeamIds:          number[];
  labelIds:            number[];
  sprintId:            number | null;
  estimatedHours:      number | null;
  parentId:            string | null;
  requesterTeamId:     number | null;
  requesterDepartmentId: number | null;
  isConfidential:      boolean;
  formData?:           Record<string, unknown>;
  /** Títulos de criterios de aceptación — mínimo 1 requerido */
  /** Títulos de criterios de aceptación — mínimo 1 requerido */
  acceptanceCriteria:  string[];
  /** IDs de usuarios resolutores a asignar al crear */
  assigneeIds?:        number[];
  /** IDs de equipos de Snipe-IT del solicitante; el backend los verifica antes de guardarlos */
  snipeAssetIds?:      number[];
};

export type MoverRequestPayload = {
  id:       string;
  columna:  KanbanColumna;
  columnId: number;
  movedBy?: number;   // ← agregar
};
export type ActualizarRequestPayload = {
  id:              string;
  updatedBy?:      number;
  titulo?:         string;
  descripcion?:    string;
  prioridad?:      Prioridad;
  progreso?:       number;
  equipoIds?:      number[];
  subTeamIds?:     number[];
  labelIds?:       number[];
  sprintId?:       number | null;
  estimatedHours?: number | null;
  loggedHours?:    number | null;
  formData?:       Record<string, unknown>; // ← nuevo
};

export type CerrarRequestPayload = {
  requestId:           string;
  closedBy:            number;
  closureNote:         string;
  targetColumnId:      number;
  attachments:         File[];
  evidenceMode?:       'new' | 'reuse' | 'skip';
  reuseFromClosureId?: number | null;
};

export type SubmitClientFeedbackPayload = {
  requestId:        string;
  submittedBy:      number;
  decision:         ClientFeedbackDecision;
  feedbackNote:     string | null;
  targetColumnId:   number;
};

export type BoardData = Record<string, Request[]>;

export type HistoryAction =
  | 'created' | 'field_update' | 'column_move'
  | 'closed' | 'reopened' | 'deleted'
  | 'criterion_added' | 'criterion_status' | 'criterion_removed' | 'criterion_edited';

export interface RequestHistoryEntry {
  id:        number;
  requestId: string;
  action:    HistoryAction;
  field:     string | null;
  oldValue:  string | null;
  newValue:  string | null;
  metadata:  Record<string, unknown> | null;
  changedAt: string;
  actor: { userId: number; userName: string; avatarUrl: string | null } | null;
}