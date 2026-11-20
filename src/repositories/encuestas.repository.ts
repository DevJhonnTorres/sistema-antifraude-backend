// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] [SQL] Encuestas y preguntas
//
// QUE HACE: todo el SQL de las tablas `encuestas`, `preguntas` y
//   `conteo_opciones` (listar, buscar, crear, abrir/cerrar, borrar, sumar votos
//   y leer resultados).
// COMO FUNCIONA:
//   1) Las lecturas (listar/buscarPorId) usan SELECT_CON_PREGUNTAS: una sola
//      consulta que une encuesta + preguntas y las empaqueta con json_agg.
//   2) crear recibe una transaccion (`tx`) para que encuesta, preguntas y
//      conteos en cero se guarden juntos o no se guarde nada.
//   3) cambiarEstado usa bloqueo optimista (columna `version`).
//   4) sumarVotoSiActiva y conteoPorOpcion alimentan la tabulacion.
// QUIEN LO USA: EncuestasService (rutas /encuestas y /admin/encuestas via
//   encuestas.controller.ts) y VotosService (buscarPorId y sumarVotoSiActiva
//   durante el voto). Se instancia en contenedor.ts.
// SI QUIERES CAMBIAR ALGO:
//   - Para agregar un campo a la encuesta (ej. `ubicacion`) -> migracion nueva
//     00N_*.sql (modelo: 002_nombre_encuesta.sql), `Encuesta`/`NuevaEncuesta`
//     en domain/tipos.ts, el INSERT de `crear` (aqui) y `crearEncuestaSchema`
//     en schemas/index.ts. Como SELECT_CON_PREGUNTAS usa `e.*`, la lectura
//     trae la columna sola. Falta exponerla: `aPublica` en
//     services/encuestas.service.ts si el votante debe verla.
//   - Para cambiar el orden del listado -> edita el ORDER BY de `listar`.
//   - Para que "cerrar" no sume version -> NO lo hagas: rompe el bloqueo
//     optimista (ver `cambiarEstado`).
//   - Para agregar un filtro al listado (ej. por titulo) -> edita `listar` y
//     el puerto EncuestasRepo en domain/puertos.ts.
// =====================================================================
import type { EncuestasRepo, Ejecutor } from '../domain/puertos.js';
import type { EncuestaConPreguntas, NuevaEncuesta } from '../domain/tipos.js';

// [BASE DE DATOS] [SQL] trae la encuesta con sus preguntas en un solo query (json_agg)
// LEFT JOIN: una encuesta sin preguntas igual aparece (FILTER evita un elemento nulo en el arreglo).
// El que usa esta constante debe cerrar con GROUP BY e.id. Une por preguntas.encuesta_id (llave foranea).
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

/**
 * [REPOSITORIO] EncuestasRepositorio: implementacion PostgreSQL del puerto EncuestasRepo.
 * COMO FUNCIONA: 1) guarda el Ejecutor (pool). 2) los metodos que escriben dentro de una
 *   transaccion reciben otro `tx` como primer parametro en vez de usar this.db.
 * RECIBE: un Ejecutor (pool) / DEVUELVE: instancia para EncuestasService y VotosService.
 * SI QUIERES CAMBIAR: la interfaz esta en domain/puertos.ts (EncuestasRepo); el cableado, en contenedor.ts.
 */
export class EncuestasRepositorio implements EncuestasRepo {
  constructor(private readonly db: Ejecutor) {}

  /**
   * [SQL] listar: encuestas con sus preguntas, mas nuevas primero.
   * COMO FUNCIONA: 1) arma WHERE segun los filtros (activas y/o de un creador; valores como $n).
   *   2) agrega GROUP BY e.id (necesario por el json_agg) y ORDER BY created_at DESC.
   * RECIBE: { soloActivas?, creadoPor? } / DEVUELVE: EncuestaConPreguntas[].
   * SI QUIERES CAMBIAR: quien decide el filtro es EncuestasService (listarPublicas / listarParaAdmin).
   */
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

  /**
   * [SQL] buscarPorId: una encuesta con sus preguntas (o null).
   * COMO FUNCIONA: 1) WHERE e.id = $1 (primary key). 2) con soloActiva agrega AND e.activa = true,
   *   asi una encuesta cerrada se ve como inexistente para el votante.
   * RECIBE: id uuid, { soloActiva? } / DEVUELVE: EncuestaConPreguntas o null.
   * SI QUIERES CAMBIAR: lo usan EncuestasService (obtenerPublica, obtenerConPermiso) y VotosService (encuestaActiva).
   */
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

  /**
   * [TRANSACCION] [SQL] crear: guarda la encuesta, sus preguntas y los conteos en cero.
   * COMO FUNCIONA: 1) INSERT en `encuestas` con RETURNING id. 2) por cada pregunta, INSERT en `preguntas`
   *   (el indice del arreglo es `orden`; unique (encuesta_id, orden)). 3) INSERT en `conteo_opciones` una fila
   *   por opcion con total 0 (unnest expande el arreglo de opciones en filas). Todo con el `tx` recibido,
   *   asi un fallo a medias hace ROLLBACK de todo.
   * RECIBE: tx, NuevaEncuesta (ya validada por Zod), creadoPor (uuid del admin) / DEVUELVE: id de la encuesta.
   * LANZA: Error generico si algun INSERT no devuelve id.
   * SI QUIERES CAMBIAR: un campo nuevo -> columna en la migracion + INSERT de aqui + schemas/index.ts.
   */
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

  /**
   * [BLOQUEO OPTIMISTA] [SQL] cambiarEstado: abre o cierra una encuesta solo si la version no cambio.
   * COMO FUNCIONA: 1) UPDATE ... WHERE id = $2 AND version = $3 y sube version + 1. 2) si otro admin
   *   modifico la encuesta antes, la version ya no coincide, ninguna fila se actualiza (rowCount 0)
   *   y devuelve false. No usa FOR UPDATE: el WHERE con la version hace de candado "optimista".
   * RECIBE: id, activa (nuevo estado), versionEsperada (la que vio el admin) / DEVUELVE: true si actualizo.
   * LANZA: nada (EncuestasService.cambiarEstado traduce false a 409 CONFLICTO_VERSION).
   * SI QUIERES CAMBIAR: si agregas otra edicion de encuesta, usa este mismo patron WHERE version = $n.
   */
  async cambiarEstado(id: string, activa: boolean, versionEsperada: number): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `UPDATE encuestas SET activa = $1, version = version + 1, updated_at = now()
       WHERE id = $2 AND version = $3`,
      [activa, id, versionEsperada],
    );
    return rowCount === 1;
  }

  /**
   * [SQL] eliminar: borra la encuesta.
   * COMO FUNCIONA: DELETE por id. Las llaves foraneas con `on delete cascade` (migracion 001) borran
   *   preguntas, tokens, votos, respuestas y conteos. La tabla `auditoria` NO tiene llaves foraneas,
   *   por eso el historial se conserva.
   * RECIBE: id / DEVUELVE: true si borro una fila.
   * SI QUIERES CAMBIAR: para "borrado suave" agrega una columna en una migracion y cambia este DELETE por UPDATE.
   */
  async eliminar(id: string): Promise<boolean> {
    const { rowCount } = await this.db.query('DELETE FROM encuestas WHERE id = $1', [id]);
    return rowCount === 1;
  }

  /**
   * [TABULACION] [SQL] sumarVotoSiActiva: total_votos + 1 solo si la encuesta sigue activa.
   * COMO FUNCIONA: 1) UPDATE ... SET total_votos = total_votos + 1 WHERE id = $1 AND activa = true
   *   (incremento atomico dentro de la transaccion SERIALIZABLE del voto). 2) si la cerraron justo ahora,
   *   no actualiza ninguna fila y devuelve false.
   * RECIBE: tx, id / DEVUELVE: true si sumo.
   * LANZA: nada (VotosService.votar lanza 409 ENCUESTA_CERRADA cuando devuelve false).
   * SI QUIERES CAMBIAR: la regla "cerrada no cuenta" vive en el WHERE de aqui.
   */
  async sumarVotoSiActiva(tx: Ejecutor, id: string): Promise<boolean> {
    const { rowCount } = await tx.query(
      'UPDATE encuestas SET total_votos = total_votos + 1 WHERE id = $1 AND activa = true',
      [id],
    );
    return rowCount === 1;
  }

  /**
   * [TABULACION] [SQL] conteoPorOpcion: totales por (pregunta, opcion) de una encuesta.
   * COMO FUNCIONA: JOIN conteo_opciones con preguntas para filtrar por encuesta_id. Solo lee los
   *   contadores ya sumados (nunca recalcula contando votos).
   * RECIBE: encuestaId / DEVUELVE: filas { pregunta_id, opcion, total }.
   * SI QUIERES CAMBIAR: EncuestasService.resultados arma el JSON final a partir de estas filas.
   */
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
