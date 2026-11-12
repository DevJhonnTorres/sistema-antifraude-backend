import { query } from '../config/db.js';
import { AppError } from '../utils/AppError.js';

// guarda un registro de auditoria. Si falla, no tumba la accion principal, solo lo avisa en consola
export const registrar = async ({
  accion,
  entidad = null,
  entidadId = null,
  actor,
  actorId = null,
  ipHash = null,
  resultado = 'ok',
  detalle = {},
}) => {
  try {
    await query(
      `INSERT INTO auditoria (accion, entidad, entidad_id, actor, actor_id, ip_hash, resultado, detalle)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [accion, entidad, entidadId, actor, actorId, ipHash, resultado, JSON.stringify(detalle)]
    );
  } catch (err) {
    console.error('No se pudo registrar auditoria:', err.message);
  }
};

export const listarAuditoria = async ({ accion, resultado, limite = 100 } = {}) => {
  const params = [];
  const where = [];

  if (accion) {
    params.push(accion);
    where.push(`accion = $${params.length}`);
  }
  if (resultado) {
    params.push(resultado);
    where.push(`resultado = $${params.length}`);
  }

  const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  params.push(Math.min(Number(limite) || 100, 500));
  const limitClause = `LIMIT $${params.length}`;

  try {
    const { rows } = await query(
      `SELECT * FROM auditoria ${whereClause} ORDER BY created_at DESC ${limitClause}`,
      params
    );
    return rows;
  } catch (err) {
    throw new AppError(err.message, 500);
  }
};
