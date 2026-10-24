import { listarAuditoria } from '../services/auditoria.service.js';

// filtros opcionales: ?accion=votar&resultado=rechazado&limite=50
export const getAuditoria = async (req, res) => {
  res.json(await listarAuditoria(req.query));
};
