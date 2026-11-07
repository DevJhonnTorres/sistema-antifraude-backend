import { consultar, enTransaccion } from '../config/db.js';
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

  // voto y respuestas se guardan juntos; la base tambien impide dos votos del mismo votante (unique en votos)
  let voto;
  try {
    voto = await enTransaccion(async (db) => {
      const { rows: [nuevo] } = await db.query(
        'insert into votos (encuesta_id, votante_id, ip_hash) values ($1, $2, $3) returning id',
        [encuesta.id, votante_id, ipHash],
      );
      for (const r of respuestas) {
        await db.query('insert into respuestas (voto_id, pregunta_id, opcion) values ($1, $2, $3)', [
          nuevo.id,
          r.pregunta_id,
          r.opcion,
        ]);
      }
      return nuevo;
    });
  } catch (err) {
    if (err.code === '23505') await rechazar('Ya votaste en esta encuesta', 409);
    throw err;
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

  const [[{ total }], respuestas] = await Promise.all([
    consultar('select count(*)::int as total from votos where encuesta_id = $1', [encuestaId]),
    consultar(
      `select r.pregunta_id, r.opcion from respuestas r
       join votos v on v.id = r.voto_id
       where v.encuesta_id = $1`,
      [encuestaId],
    ),
  ]);

  // cuenta cuantas veces se eligio cada opcion de cada pregunta
  const conteo = {};
  for (const r of respuestas) {
    conteo[r.pregunta_id] ??= {};
    conteo[r.pregunta_id][r.opcion] = (conteo[r.pregunta_id][r.opcion] ?? 0) + 1;
  }

  return {
    id: encuesta.id,
    titulo: encuesta.titulo,
    total_votos: total,
    preguntas: encuesta.preguntas.map((pregunta) => ({
      id: pregunta.id,
      texto: pregunta.texto,
      conteo: Object.fromEntries(pregunta.opciones.map((o) => [o, conteo[pregunta.id]?.[o] ?? 0])),
    })),
  };
};
