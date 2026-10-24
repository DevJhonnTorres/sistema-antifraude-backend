import { getSupabase } from '../config/supabase.js';
import { AppError } from '../utils/AppError.js';
import { registrar } from './auditoria.service.js';
import { obtenerEncuesta } from './encuestas.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// el votante_id lo crea el navegador la primera vez (un uuid guardado en localStorage)
const esVotanteValido = (id) => typeof id === 'string' && UUID.test(id);

// regla anti-fraude: cada pregunta se responde una sola vez, con una opcion valida
// devuelve null si esta bien, o el mensaje del error
export const validarRespuestas = (preguntas, respuestas) => {
  if (!Array.isArray(respuestas)) return 'Faltan las respuestas';

  const porPregunta = new Map(respuestas.map((r) => [r?.pregunta_id, r?.opcion]));
  if (porPregunta.size !== respuestas.length) return 'Hay preguntas repetidas en el voto';

  for (const pregunta of preguntas) {
    const opcion = porPregunta.get(pregunta.id);
    if (opcion === undefined) return `Falta responder: ${pregunta.texto}`;
    if (!pregunta.opciones.includes(opcion)) return `Opcion no valida en: ${pregunta.texto}`;
  }

  if (respuestas.length !== preguntas.length) return 'El voto incluye preguntas que no son de esta encuesta';
  return null;
};

export const votar = async (encuestaId, { votante_id, respuestas } = {}, ipHash) => {
  const rechazar = async (mensaje, codigo) => {
    await registrar({
      accion: 'votar',
      entidad: 'encuesta',
      entidadId: encuestaId,
      actor: 'votante',
      actorId: typeof votante_id === 'string' ? votante_id : null,
      ipHash,
      resultado: 'rechazado',
      detalle: { motivo: mensaje },
    });
    throw new AppError(mensaje, codigo);
  };

  if (!esVotanteValido(votante_id)) await rechazar('Identificador de votante no valido', 400);

  const encuesta = await obtenerEncuesta(encuestaId, { soloActiva: true });

  const motivoRechazo = validarRespuestas(encuesta.preguntas, respuestas);
  if (motivoRechazo) await rechazar(motivoRechazo, 400);

  // la base tambien impide dos votos del mismo votante (unique en votos)
  const db = getSupabase();
  const { data: voto, error: errorVoto } = await db
    .from('votos')
    .insert({ encuesta_id: encuesta.id, votante_id, ip_hash: ipHash })
    .select('id')
    .single();

  if (errorVoto) {
    if (errorVoto.code === '23505') await rechazar('Ya votaste en esta encuesta', 409);
    throw new AppError(errorVoto.message, 500);
  }

  const filas = respuestas.map((r) => ({ voto_id: voto.id, pregunta_id: r.pregunta_id, opcion: r.opcion }));
  const { error: errorRespuestas } = await db.from('respuestas').insert(filas);
  if (errorRespuestas) {
    // si falla guardar las respuestas, borramos el voto para que pueda intentarlo otra vez
    await db.from('votos').delete().eq('id', voto.id);
    throw new AppError(errorRespuestas.message, 500);
  }

  await registrar({
    accion: 'votar',
    entidad: 'encuesta',
    entidadId: encuesta.id,
    actor: 'votante',
    actorId: votante_id,
    ipHash,
    detalle: { voto_id: voto.id },
  });

  return { ok: true };
};

export const obtenerResultados = async (encuestaId) => {
  const encuesta = await obtenerEncuesta(encuestaId);
  const db = getSupabase();

  const [{ count, error: errorTotal }, { data: respuestas, error: errorRespuestas }] = await Promise.all([
    db.from('votos').select('id', { count: 'exact', head: true }).eq('encuesta_id', encuestaId),
    db.from('respuestas').select('pregunta_id, opcion, votos!inner(encuesta_id)').eq('votos.encuesta_id', encuestaId),
  ]);
  if (errorTotal || errorRespuestas) throw new AppError((errorTotal || errorRespuestas).message, 500);

  // cuenta cuantas veces se eligio cada opcion de cada pregunta
  const conteo = {};
  for (const r of respuestas) {
    conteo[r.pregunta_id] ??= {};
    conteo[r.pregunta_id][r.opcion] = (conteo[r.pregunta_id][r.opcion] ?? 0) + 1;
  }

  return {
    id: encuesta.id,
    titulo: encuesta.titulo,
    total_votos: count ?? 0,
    preguntas: encuesta.preguntas.map((pregunta) => ({
      id: pregunta.id,
      texto: pregunta.texto,
      conteo: Object.fromEntries(pregunta.opciones.map((o) => [o, conteo[pregunta.id]?.[o] ?? 0])),
    })),
  };
};
