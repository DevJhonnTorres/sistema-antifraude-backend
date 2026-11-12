import { pool, query } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { registrar } from './auditoria.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const esUuid = (id) => typeof id === 'string' && UUID.test(id);

export const listarEncuestas = async ({ soloActivas = false } = {}) => {
  try {
    const sql = `
      SELECT e.*,
        COALESCE(
          json_agg(
            json_build_object(
              'id', p.id,
              'encuesta_id', p.encuesta_id,
              'texto', p.texto,
              'opciones', p.opciones,
              'orden', p.orden
            ) ORDER BY p.orden
          ) FILTER (WHERE p.id IS NOT NULL), '[]'::json
        ) AS preguntas
      FROM encuestas e
      LEFT JOIN preguntas p ON p.encuesta_id = e.id
      ${soloActivas ? 'WHERE e.activa = true' : ''}
      GROUP BY e.id
      ORDER BY e.created_at DESC
    `;
    const { rows } = await query(sql);
    return rows;
  } catch (err) {
    throw new AppError(err.message, 500);
  }
};

export const obtenerEncuesta = async (id, { soloActiva = false } = {}) => {
  if (!esUuid(id)) throw new AppError('Encuesta no encontrada', 404);

  try {
    const sql = `
      SELECT e.*,
        COALESCE(
          json_agg(
            json_build_object(
              'id', p.id,
              'encuesta_id', p.encuesta_id,
              'texto', p.texto,
              'opciones', p.opciones,
              'orden', p.orden
            ) ORDER BY p.orden
          ) FILTER (WHERE p.id IS NOT NULL), '[]'::json
        ) AS preguntas
      FROM encuestas e
      LEFT JOIN preguntas p ON p.encuesta_id = e.id
      WHERE e.id = $1 ${soloActiva ? 'AND e.activa = true' : ''}
      GROUP BY e.id
    `;
    const { rows } = await query(sql, [id]);
    if (!rows.length || (soloActiva && !rows[0].activa)) {
      throw new AppError('Encuesta no encontrada', 404);
    }
    return rows[0];
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(err.message, 500);
  }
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

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO encuestas (titulo, descripcion) VALUES ($1, $2) RETURNING *`,
      [datos.titulo.trim(), datos.descripcion?.trim() ?? '']
    );
    const encuesta = rows[0];

    for (let orden = 0; orden < datos.preguntas.length; orden++) {
      const pregunta = datos.preguntas[orden];
      await client.query(
        `INSERT INTO preguntas (encuesta_id, texto, opciones, orden) VALUES ($1, $2, $3, $4)`,
        [
          encuesta.id,
          pregunta.texto.trim(),
          JSON.stringify(pregunta.opciones.map((o) => o.trim())),
          orden,
        ]
      );
    }

    await client.query('COMMIT');

    await registrar({
      accion: 'crear_encuesta',
      entidad: 'encuesta',
      entidadId: encuesta.id,
      actor: 'admin',
      ipHash,
      detalle: { titulo: encuesta.titulo },
    });

    return obtenerEncuesta(encuesta.id);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err instanceof AppError) throw err;
    throw new AppError(err.message, 500);
  } finally {
    client.release();
  }
};

export const cambiarEstadoEncuesta = async (id, activa, ipHash) => {
  if (typeof activa !== 'boolean') throw new AppError('Indica activa: true o false', 400);
  await obtenerEncuesta(id);

  try {
    await query(`UPDATE encuestas SET activa = $1 WHERE id = $2`, [activa, id]);

    await registrar({
      accion: activa ? 'abrir_encuesta' : 'cerrar_encuesta',
      entidad: 'encuesta',
      entidadId: id,
      actor: 'admin',
      ipHash,
    });

    return obtenerEncuesta(id);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(err.message, 500);
  }
};

export const eliminarEncuesta = async (id, ipHash) => {
  await obtenerEncuesta(id);

  try {
    await query(`DELETE FROM encuestas WHERE id = $1`, [id]);
    await registrar({ accion: 'eliminar_encuesta', entidad: 'encuesta', entidadId: id, actor: 'admin', ipHash });
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(err.message, 500);
  }
};
