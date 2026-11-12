// =====================================================================
// [CONTROLADOR] [AUDITORIA]
// =====================================================================
import type { RequestHandler } from 'express';
import { filtroAuditoriaSchema } from '../schemas/index.js';
import type { AuditoriaService } from '../services/auditoria.service.js';

export const crearAuditoriaController = (auditoria: AuditoriaService) =>
  ({
    // GET /api/admin/auditoria?accion=votar&resultado=rechazado&limite=50
    listar: async (req, res) => {
      res.json(await auditoria.listar(filtroAuditoriaSchema.parse(req.query)));
    },
    // GET /api/admin/auditoria/verificar   recalcula la cadena de hashes
    verificar: async (_req, res) => {
      res.json(await auditoria.verificarIntegridad());
    },
  }) satisfies Record<string, RequestHandler>;
