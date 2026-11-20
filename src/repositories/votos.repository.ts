// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] [SQL] Votos, respuestas y tabulacion
//
// QUE HACE: SQL de las tablas `votos`, `respuestas` y `conteo_opciones`:
//   saber si una huella ya voto, contar rafagas por red, registrar el voto y
//   sumar el conteo de cada opcion.
// COMO FUNCIONA:
//   1) Paso 1 (solicitarToken): existeHuella y contarRecientesPorRed son
//      lecturas rapidas que alimentan las reglas anti-fraude.
//   2) Paso 2 (votar), dentro de UNA transaccion SERIALIZABLE: crear inserta el
//      voto, guardarRespuestas inserta una fila por pregunta y sumarConteo
//      suma +1 a cada opcion elegida.
//   3) La garantia "una huella = un voto" la da el unique (encuesta_id,
//      huella_hash) de la migracion 001, no una validacion en codigo.
// QUIEN LO USA: VotosService (services/votos.service.ts) desde las rutas
//   POST /api/encuestas/:id/token y /votar (votos.controller.ts).
// SI QUIERES CAMBIAR ALGO:
//   - Para guardar un dato extra del voto (ej. zona horaria) -> migracion
//     nueva, el INSERT de `crear`, la interfaz en domain/puertos.ts (VotosRepo)
//     y quien lo arma en VotosService.votar.
//   - Para cambiar la ventana de la rafaga por red (hoy 1 hora) -> NO es aqui:
//     la variable `unaHoraAtras` de VotosService.solicitarToken.
//   - Para permitir 2 votos por dispositivo -> habria que cambiar el unique
//     de la tabla `votos` en una migracion nueva (no se edita la 001) y
//     la captura del 23505 en VotosService.votar.
// =====================================================================
import type { Ejecutor, VotosRepo } from '../domain/puertos.js';

/**
 * [REPOSITORIO] VotosRepositorio: implementacion PostgreSQL del puerto VotosRepo.
 * COMO FUNCIONA: 1) guarda el Ejecutor (pool). 2) los metodos del paso 2 reciben `tx`.
 * RECIBE: un Ejecutor (pool) / DEVUELVE: instancia para VotosService.
 * SI QUIERES CAMBIAR: la interfaz esta en domain/puertos.ts (VotosRepo); el cableado, en contenedor.ts.
 */
export class VotosRepositorio implements VotosRepo {
  constructor(private readonly db: Ejecutor) {}

  /**
   * [HUELLA DIGITAL] [SQL] existeHuella: dice si esta huella ya voto en esta encuesta.
   * COMO FUNCIONA: SELECT 1 FROM votos WHERE encuesta_id = $1 AND huella_hash = $2; usa el indice del
   *   unique (encuesta_id, huella_hash). Es una comprobacion rapida de cortesia: la garantia real es el unique.
   * RECIBE: encuestaId, huellaHash (con sal) / DEVUELVE: true si ya hay un voto.
   * SI QUIERES CAMBIAR: lo llama VotosService.solicitarToken (409 YA_VOTO).
   */
  async existeHuella(encuestaId: string, huellaHash: string): Promise<boolean> {
    const { rowCount } = await this.db.query('SELECT 1 FROM votos WHERE encuesta_id = $1 AND huella_hash = $2', [
      encuestaId,
      huellaHash,
    ]);
    return (rowCount ?? 0) > 0;
  }

  /**
   * [ANTI-FRAUDE] [SQL] contarRecientesPorRed: cuantos votos llegaron desde el mismo segmento de red desde <desde>.
   * COMO FUNCIONA: count(*) WHERE encuesta_id, red_hash y created_at >= $3; usa el indice votos_por_red
   *   (encuesta_id, red_hash, created_at) de la migracion 001. red_hash es el hash del segmento /24 (IPv4) o /64 (IPv6).
   * RECIBE: encuestaId, redHash, desde (Date) / DEVUELVE: numero de votos.
   * SI QUIERES CAMBIAR: el umbral que decide si es rafaga es MAX_VOTOS_POR_RED_HORA (config/env.ts) y los
   *   puntos que suma, domain/antifraude.ts:evaluarRiesgo.
   */
  async contarRecientesPorRed(encuestaId: string, redHash: string, desde: Date): Promise<number> {
    const { rows } = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM votos WHERE encuesta_id = $1 AND red_hash = $2 AND created_at >= $3`,
      [encuestaId, redHash, desde],
    );
    return rows[0]?.total ?? 0;
  }

  /**
   * [ANTI-FRAUDE] [SQL] crear: inserta el voto dentro de la transaccion y devuelve su id (el comprobante).
   * COMO FUNCIONA: 1) INSERT en `votos` con RETURNING id. 2) `token_id` es unique: un token solo respalda
   *   un voto. 3) si la huella ya voto, PostgreSQL lanza 23505 (unique encuesta_id + huella_hash) y el
   *   servicio responde 409 YA_VOTO. Esto cubre la carrera de dos tokens distintos con la misma huella.
   * RECIBE: tx, { encuestaId, tokenId, huellaHash, ipHash, redHash, puntajeRiesgo } / DEVUELVE: id del voto.
   * LANZA: error pg 23505 (lo captura VotosService.votar); Error generico si no devuelve id.
   */
  async crear(
    tx: Ejecutor,
    datos: {
      encuestaId: string;
      tokenId: string;
      huellaHash: string;
      ipHash: string;
      redHash: string;
      puntajeRiesgo: number;
    },
  ): Promise<string> {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO votos (encuesta_id, token_id, huella_hash, ip_hash, red_hash, puntaje_riesgo)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [datos.encuestaId, datos.tokenId, datos.huellaHash, datos.ipHash, datos.redHash, datos.puntajeRiesgo],
    );
    const id = rows[0]?.id;
    if (!id) throw new Error('No se pudo registrar el voto');
    return id;
  }

  /**
   * [SQL] guardarRespuestas: inserta todas las respuestas de un voto en una sola sentencia.
   * COMO FUNCIONA: INSERT ... SELECT ... FROM unnest($2::uuid[], $3::text[]) expande dos arreglos
   *   (preguntas y opciones) en filas; evita un INSERT por pregunta. unique (voto_id, pregunta_id).
   * RECIBE: tx, votoId, respuestas [{ pregunta_id, opcion }] / DEVUELVE: void.
   * SI QUIERES CAMBIAR: la validacion de que las respuestas sean validas ya la hizo domain/antifraude.ts:validarRespuestas.
   */
  async guardarRespuestas(
    tx: Ejecutor,
    votoId: string,
    respuestas: { pregunta_id: string; opcion: string }[],
  ): Promise<void> {
    await tx.query(
      `INSERT INTO respuestas (voto_id, pregunta_id, opcion)
       SELECT $1, r.pregunta_id, r.opcion FROM unnest($2::uuid[], $3::text[]) AS r(pregunta_id, opcion)`,
      [votoId, respuestas.map((r) => r.pregunta_id), respuestas.map((r) => r.opcion)],
    );
  }

  /**
   * [TABULACION] [SQL] sumarConteo: +1 atomico a la opcion elegida (dentro de la transaccion SERIALIZABLE del voto).
   * COMO FUNCIONA: UPDATE conteo_opciones SET total = total + 1 WHERE pregunta_id = $1 AND opcion = $2
   *   (primary key (pregunta_id, opcion)). Si la opcion no existe, no actualiza nada y devuelve false.
   *   Si dos votos chocan sobre la misma fila, PostgreSQL aborta uno (40001) y el transaccionador reintenta.
   * RECIBE: tx, preguntaId, opcion / DEVUELVE: true si sumo.
   * LANZA: nada (VotosService.votar lanza 400 RESPUESTAS_INVALIDAS cuando devuelve false).
   */
  async sumarConteo(tx: Ejecutor, preguntaId: string, opcion: string): Promise<boolean> {
    const { rowCount } = await tx.query(
      'UPDATE conteo_opciones SET total = total + 1 WHERE pregunta_id = $1 AND opcion = $2',
      [preguntaId, opcion],
    );
    return rowCount === 1;
  }
}
