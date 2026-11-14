// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] Encuestas y preguntas
// =====================================================================
import type { EncuestasRepo, Ejecutor } from '../domain/puertos.js';
import type { EncuestaConPreguntas, NuevaEncuesta } from '../domain/tipos.js';

// [BASE DE DATOS] trae la encuesta con sus preguntas en un solo query (json_agg)
const SELECT_CON_PREGUNTAS = `
  SELECT e.*,
    COALESCE(
      json_agg(
        json_build_object('id', p.id, 'encuesta_id', p.encuesta_id, 'texto', p.texto, 'opciones', p.opciones, 'orden', p.orden)
        ORDER BY p.orden
      ) FILTER (WHERE p.id IS NOT NULL),
      '[]'::json
    ) AS preguntas
  FROM encuestas e
  LEFT JOIN preguntas p ON p.encuesta_id = e.id
`;

export class EncuestasRepositorio implements EncuestasRepo {
  constructor(private readonly db: Ejecutor) {}

  async listar({
    soloActivas = false,
    creadoPor,
  }: {
    soloActivas?: boolean;
    creadoPor?: string;
  }): Promise<EncuestaConPreguntas[]> {
    const condiciones: string[] = [];
    const params: unknown[] = [];
    if (soloActivas) condiciones.push('e.activa = true');
    if (creadoPor) {
      params.push(creadoPor);
      condiciones.push(`e.creado_por = $${params.length}`);
    }
    const where = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';
    const { rows } = await this.db.query<EncuestaConPreguntas>(
      `${SELECT_CON_PREGUNTAS} ${where} GROUP BY e.id ORDER BY e.created_at DESC`,
      params,
    );
    return rows;
  }

  async buscarPorId(
    id: string,
    { soloActiva = false }: { soloActiva?: boolean } = {},
  ): Promise<EncuestaConPreguntas | null> {
    const { rows } = await this.db.query<EncuestaConPreguntas>(
      `${SELECT_CON_PREGUNTAS} WHERE e.id = $1 ${soloActiva ? 'AND e.activa = true' : ''} GROUP BY e.id`,
      [id],
    );
    return rows[0] ?? null;
  }

  // [TRANSACCION] se llama dentro de una transaccion: encuesta + preguntas + conteos en cero
  async crear(tx: Ejecutor, datos: NuevaEncuesta, creadoPor: string): Promise<string> {
    const { rows } = await tx.query<{ id: string }>(
      // [CAMPO NOMBRE] se guarda junto al titulo
      `INSERT INTO encuestas (titulo, nombre, descripcion, redes_permitidas, creado_por) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [datos.titulo, datos.nombre, datos.descripcion, datos.redes_permitidas, creadoPor],
    );
    const encuestaId = rows[0]?.id;
    if (!encuestaId) throw new Error('No se pudo crear la encuesta');

    for (const [orden, pregunta] of datos.preguntas.entries()) {
      const { rows: filasPregunta } = await tx.query<{ id: string }>(
        `INSERT INTO preguntas (encuesta_id, texto, opciones, orden) VALUES ($1, $2, $3, $4) RETURNING id`,
        [encuestaId, pregunta.texto, JSON.stringify(pregunta.opciones), orden],
      );
      const preguntaId = filasPregunta[0]?.id;
      if (!preguntaId) throw new Error('No se pudo crear la pregunta');

      // [TABULACION] cada opcion arranca con conteo 0
      await tx.query(`INSERT INTO conteo_opciones (pregunta_id, opcion) SELECT $1, unnest($2::text[])`, [
        preguntaId,
        pregunta.opciones,
      ]);
    }
    return encuestaId;
  }

  // ---------------------------------------------------------------------
  // [BLOQUEO OPTIMISTA] solo actualiza si la version no cambio desde que el
  // admin la leyo. Si otro admin la modifico antes, devuelve false (=> 409).
  // ---------------------------------------------------------------------
  async cambiarEstado(id: string, activa: boolean, versionEsperada: number): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `UPDATE encuestas SET activa = $1, version = version + 1, updated_at = now()
       WHERE id = $2 AND version = $3`,
      [activa, id, versionEsperada],
    );
    return rowCount === 1;
  }

  async eliminar(id: string): Promise<boolean> {
    const { rowCount } = await this.db.query('DELETE FROM encuestas WHERE id = $1', [id]);
    return rowCount === 1;
  }

  // [TABULACION] suma el voto SOLO si la encuesta sigue activa (si la cerraron justo ahora, no cuenta)
  async sumarVotoSiActiva(tx: Ejecutor, id: string): Promise<boolean> {
    const { rowCount } = await tx.query(
      'UPDATE encuestas SET total_votos = total_votos + 1 WHERE id = $1 AND activa = true',
      [id],
    );
    return rowCount === 1;
  }

  async conteoPorOpcion(encuestaId: string): Promise<{ pregunta_id: string; opcion: string; total: number }[]> {
    const { rows } = await this.db.query<{ pregunta_id: string; opcion: string; total: number }>(
      `SELECT c.pregunta_id, c.opcion, c.total
       FROM conteo_opciones c JOIN preguntas p ON p.id = c.pregunta_id
       WHERE p.encuesta_id = $1`,
      [encuestaId],
    );
    return rows;
  }
}
