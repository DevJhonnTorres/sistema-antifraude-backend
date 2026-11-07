import { consultar } from '../config/db.js';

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
    await consultar(
      `insert into auditoria (accion, entidad, entidad_id, actor, actor_id, ip_hash, resultado, detalle)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [accion, entidad, entidadId, actor, actorId, ipHash, resultado, detalle],
    );
  } catch (err) {
    console.error('No se pudo registrar auditoria:', err.message);
  }
};

export const listarAuditoria = async ({ accion, resultado, limite = 100 } = {}) => {
  // los filtros son opcionales: si no llegan, el "is null" deja pasar todas las filas
  return consultar(
    `select * from auditoria
     where ($1::text is null or accion = $1) and ($2::text is null or resultado = $2)
     order by created_at desc
     limit $3`,
    [accion || null, resultado || null, Math.min(Number(limite) || 100, 500)],
  );
};
