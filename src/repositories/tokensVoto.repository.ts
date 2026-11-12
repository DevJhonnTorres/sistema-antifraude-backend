// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] [TOKEN DE VOTO] Tokens de un solo uso
// =====================================================================
import type { Ejecutor, TokensVotoRepo } from '../domain/puertos.js';
import type { TokenVoto } from '../domain/tipos.js';

export class TokensVotoRepositorio implements TokensVotoRepo {
  constructor(private readonly db: Ejecutor) {}

  async crear(datos: {
    encuestaId: string;
    tokenHash: string;
    huellaHash: string;
    ipHash: string;
    puntajeRiesgo: number;
    venceAt: Date;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO tokens_voto (encuesta_id, token_hash, huella_hash, ip_hash, puntaje_riesgo, vence_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [datos.encuestaId, datos.tokenHash, datos.huellaHash, datos.ipHash, datos.puntajeRiesgo, datos.venceAt],
    );
  }

  // [BLOQUEO PESIMISTA] SELECT ... FOR UPDATE: dos peticiones con el mismo token
  // no pueden usarlo a la vez; la segunda espera y lo encuentra ya usado.
  async bloquearPorHash(tx: Ejecutor, encuestaId: string, tokenHash: string): Promise<TokenVoto | null> {
    const { rows } = await tx.query<TokenVoto>(
      `SELECT id, encuesta_id, huella_hash, puntaje_riesgo, vence_at, usado_at FROM tokens_voto
       WHERE token_hash = $1 AND encuesta_id = $2 FOR UPDATE`,
      [tokenHash, encuestaId],
    );
    return rows[0] ?? null;
  }

  async marcarUsado(tx: Ejecutor, id: string): Promise<void> {
    await tx.query('UPDATE tokens_voto SET usado_at = now() WHERE id = $1', [id]);
  }

  // [COLA ASINCRONA] limpieza: borra tokens vencidos que nunca se usaron
  async eliminarVencidos(): Promise<number> {
    const { rowCount } = await this.db.query(
      `DELETE FROM tokens_voto WHERE usado_at IS NULL AND vence_at < now() - interval '1 hour'`,
    );
    return rowCount ?? 0;
  }
}
