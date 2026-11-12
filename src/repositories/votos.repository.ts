// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] Votos, respuestas y tabulacion
// =====================================================================
import type { Ejecutor, VotosRepo } from '../domain/puertos.js';

export class VotosRepositorio implements VotosRepo {
  constructor(private readonly db: Ejecutor) {}

  async existeHuella(encuestaId: string, huellaHash: string): Promise<boolean> {
    const { rowCount } = await this.db.query('SELECT 1 FROM votos WHERE encuesta_id = $1 AND huella_hash = $2', [
      encuestaId,
      huellaHash,
    ]);
    return (rowCount ?? 0) > 0;
  }

  // [ANTI-FRAUDE] cuantos votos llegaron desde el mismo segmento de red desde <desde>
  async contarRecientesPorRed(encuestaId: string, redHash: string, desde: Date): Promise<number> {
    const { rows } = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM votos WHERE encuesta_id = $1 AND red_hash = $2 AND created_at >= $3`,
      [encuestaId, redHash, desde],
    );
    return rows[0]?.total ?? 0;
  }

  // [ANTI-FRAUDE] si la huella ya voto, PostgreSQL lanza 23505 (unique) y el servicio responde 409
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

  // [TABULACION] +1 atomico a la opcion elegida (dentro de la transaccion SERIALIZABLE del voto)
  async sumarConteo(tx: Ejecutor, preguntaId: string, opcion: string): Promise<boolean> {
    const { rowCount } = await tx.query(
      'UPDATE conteo_opciones SET total = total + 1 WHERE pregunta_id = $1 AND opcion = $2',
      [preguntaId, opcion],
    );
    return rowCount === 1;
  }
}
