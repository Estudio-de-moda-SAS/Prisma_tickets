-- Equipos de Snipe-IT vinculados a un ticket de Listo (SOLVI).
-- Formato: [{ "assetId": 462, "assetTag": "PRUEBA-001", "label": "...", "serial": "...", "maintenanceId": 5 }]
-- El historial vive en Snipe-IT (un mantenimiento por ticket y equipo);
-- aquí solo queda el vínculo, que soporte ve en el detalle del ticket.
ALTER TABLE public."TBL_Ticket_Solvi"
  ADD COLUMN IF NOT EXISTS ticket_solvi_snipe_assets jsonb NOT NULL DEFAULT '[]'::jsonb;
