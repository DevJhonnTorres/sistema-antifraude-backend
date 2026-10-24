import { getSupabase } from '../config/supabase.js';
import { AppError } from '../utils/AppError.js';
import { registrar } from './auditoria.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const esUuid = (id) => typeof id === 'string' && UUID.test(id);

const tabla = () => getSupabase().from('encuestas');

export const listarEncuestas = async ({ soloActivas = false } = {}) => {
  let consulta = tabla()
    .select('*, preguntas(*)')
    .order('created_at', { ascending: false })
    .order('orden', { referencedTable: 'preguntas' });

  if (soloActivas) consulta = consulta.eq('activa', true);

  const { data, error } = await consulta;
  if (error) throw new AppError(error.message, 500);
  return data;
};

export const obtenerEncuesta = async (id, { soloActiva = false } = {}) => {
  if (!esUuid(id)) throw new AppError('Encuesta no encontrada', 404);

  const { data, error } = await tabla()
    .select('*, preguntas(*)')
    .eq('id', id)
    .order('orden', { referencedTable: 'preguntas' })
    .maybeSingle();

  if (error) throw new AppError(error.message, 500);
  if (!data || (soloActiva && !data.activa)) throw new AppError('Encuesta no encontrada', 404);
  return data;
};

// revisa los datos antes de guardar: titulo, preguntas y al menos dos opciones por pregunta
const validarEncuesta = ({ titulo, descripcion, preguntas }) => {
  if (typeof titulo !== 'string' || !titulo.trim()) throw new AppError('El titulo es obligatorio', 400);
  if (descripcion !== undefined && typeof descripcion !== 'string') {
    throw new AppError('La descripcion debe ser texto', 400);
  }
  if (!Array.isArray(preguntas) || preguntas.length === 0) {
    throw new AppError('Agrega al menos una pregunta', 400);
  }

  for (const pregunta of preguntas) {
    if (typeof pregunta.texto !== 'string' || !pregunta.texto.trim()) {
      throw new AppError('Cada pregunta necesita texto', 400);
    }
    const opciones = pregunta.opciones;
    const validas = Array.isArray(opciones) && opciones.length >= 2 && opciones.every((o) => typeof o === 'string' && o.trim());
    if (!validas) throw new AppError('Cada pregunta necesita al menos 2 opciones', 400);
    if (new Set(opciones.map((o) => o.trim())).size !== opciones.length) {
      throw new AppError('Las opciones de una pregunta no pueden repetirse', 400);
    }
  }
};

export const crearEncuesta = async (datos, ipHash) => {
  validarEncuesta(datos);

  const { data: encuesta, error } = await tabla()
    .insert({ titulo: datos.titulo.trim(), descripcion: datos.descripcion?.trim() ?? '' })
    .select()
    .single();
  if (error) throw new AppError(error.message, 500);

  const filas = datos.preguntas.map((pregunta, orden) => ({
    encuesta_id: encuesta.id,
    texto: pregunta.texto.trim(),
    opciones: pregunta.opciones.map((o) => o.trim()),
    orden,
  }));

  const { error: errorPreguntas } = await getSupabase().from('preguntas').insert(filas);
  if (errorPreguntas) {
    // si las preguntas fallan, borramos la encuesta para no dejar una a medias
    await tabla().delete().eq('id', encuesta.id);
    throw new AppError(errorPreguntas.message, 500);
  }

  await registrar({
    accion: 'crear_encuesta',
    entidad: 'encuesta',
    entidadId: encuesta.id,
    actor: 'admin',
    ipHash,
    detalle: { titulo: encuesta.titulo },
  });

  return obtenerEncuesta(encuesta.id);
};

export const cambiarEstadoEncuesta = async (id, activa, ipHash) => {
  if (typeof activa !== 'boolean') throw new AppError('Indica activa: true o false', 400);
  await obtenerEncuesta(id);

  const { error } = await tabla().update({ activa }).eq('id', id);
  if (error) throw new AppError(error.message, 500);

  await registrar({
    accion: activa ? 'abrir_encuesta' : 'cerrar_encuesta',
    entidad: 'encuesta',
    entidadId: id,
    actor: 'admin',
    ipHash,
  });

  return obtenerEncuesta(id);
};

export const eliminarEncuesta = async (id, ipHash) => {
  await obtenerEncuesta(id);

  const { error } = await tabla().delete().eq('id', id);
  if (error) throw new AppError(error.message, 500);

  await registrar({ accion: 'eliminar_encuesta', entidad: 'encuesta', entidadId: id, actor: 'admin', ipHash });
};
