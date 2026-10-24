import { getSupabase } from '../config/supabase.js';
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
    const { error } = await getSupabase().from('auditoria').insert({
      accion,
      entidad,
      entidad_id: entidadId,
      actor,
      actor_id: actorId,
      ip_hash: ipHash,
      resultado,
      detalle,
    });
    if (error) console.error('No se pudo registrar auditoria:', error.message);
  } catch (err) {
    console.error('No se pudo registrar auditoria:', err.message);
  }
};

export const listarAuditoria = async ({ accion, resultado, limite = 100 } = {}) => {
  let consulta = getSupabase()
    .from('auditoria')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(Math.min(Number(limite) || 100, 500));

  if (accion) consulta = consulta.eq('accion', accion);
  if (resultado) consulta = consulta.eq('resultado', resultado);

  const { data, error } = await consulta;
  if (error) throw new AppError(error.message, 500);
  return data;
};
