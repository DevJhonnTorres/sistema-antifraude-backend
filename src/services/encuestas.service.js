import { consultar, enTransaccion } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { registrar } from './auditoria.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const esUuid = (id) => typeof id === 'string' && UUID.test(id);

// cada encuesta trae sus preguntas en orden, como lista JSON
const SELECT_ENCUESTA = `
  select e.*,
    coalesce((select json_agg(p order by p.orden) from preguntas p where p.encuesta_id = e.id), '[]') as preguntas
  from encuestas e`;

export const listarEncuestas = async ({ soloActivas = false } = {}) => {
  return consultar(`${SELECT_ENCUESTA} where ($1::boolean is false or e.activa) order by e.created_at desc`, [soloActivas]);
};

export const obtenerEncuesta = async (id, { soloActiva = false } = {}) => {
  if (!esUuid(id)) throw new AppError('Encuesta no encontrada', 404);

  const [encuesta] = await consultar(`${SELECT_ENCUESTA} where e.id = $1`, [id]);
  if (!encuesta || (soloActiva && !encuesta.activa)) throw new AppError('Encuesta no encontrada', 404);
  return encuesta;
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

  // encuesta y preguntas se guardan juntas: si algo falla no queda una encuesta a medias
  const encuesta = await enTransaccion(async (db) => {
    const { rows: [nueva] } = await db.query(
      'insert into encuestas (titulo, descripcion) values ($1, $2) returning *',
      [datos.titulo.trim(), datos.descripcion?.trim() ?? ''],
    );

    for (const [orden, pregunta] of datos.preguntas.entries()) {
      await db.query('insert into preguntas (encuesta_id, texto, opciones, orden) values ($1, $2, $3, $4)', [
        nueva.id,
        pregunta.texto.trim(),
        // jsonb: pg convertiria un arreglo de JS en arreglo de Postgres, por eso va como texto JSON
        JSON.stringify(pregunta.opciones.map((o) => o.trim())),
        orden,
      ]);
    }
    return nueva;
  });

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

  await consultar('update encuestas set activa = $1 where id = $2', [activa, id]);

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

  await consultar('delete from encuestas where id = $1', [id]);

  await registrar({ accion: 'eliminar_encuesta', entidad: 'encuesta', entidadId: id, actor: 'admin', ipHash });
};
