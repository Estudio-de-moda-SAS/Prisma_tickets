-- Equipos de Snipe-IT vinculados a un ticket.
-- Formato: [{ "assetId": 224, "assetTag": "1-0003", "maintenanceId": 15 }]
-- El historial vive en Snipe-IT (un mantenimiento por ticket y equipo);
-- PRISMA solo guarda el vínculo.
ALTER TABLE public."TBL_Requests"
  ADD COLUMN IF NOT EXISTS "Request_Snipe_Assets" jsonb NOT NULL DEFAULT '[]'::jsonb;
