// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] [TOKEN DE VOTO] [SQL] Tokens de un solo uso
//
// QUE HACE: guarda en `tokens_voto` el hash del token que se entrega al
//   votante, lo bloquea al votar, lo marca como usado y borra los vencidos.
// COMO FUNCIONA:
//   1) Paso 1 del voto (VotosService.solicitarToken): `crear` guarda SOLO el
//      hash del token, ligado a la huella, con fecha de vencimiento.
//   2) Paso 2 (VotosService.votar, transaccion SERIALIZABLE): `bloquearPorHash`
//      lo lee con FOR UPDATE y `marcarUsado` le pone usado_at.
//   3) La cola de mantenimiento llama `eliminarVencidos` periodicamente.
// QUIEN LO USA: POST /api/encuestas/:id/token y /votar -> votos.controller.ts
//   -> VotosService -> este repositorio. Se instancia en contenedor.ts.
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar cuanto vive el token -> NO es aqui: variable
//     TOKEN_VOTO_MINUTOS (config/env.ts, .env.example); VotosService la usa
//     en solicitarToken (venceAt).
//   - Para guardar otro dato del token (ej. user-agent) -> migracion nueva,
//     `TokenVoto` en domain/tipos.ts, el INSERT de `crear` y el SELECT de
//     `bloquearPorHash` (este SELECT lista las columnas a mano, no usa `*`).
//   - Para conservar los tokens vencidos mas tiempo -> edita el interval
//     '1 hour' de `eliminarVencidos`.
// =====================================================================
import type { Ejecutor, TokensVotoRepo } from '../domain/puertos.js';
import type { TokenVoto } from '../domain/tipos.js';

/**
 * [REPOSITORIO] TokensVotoRepositorio: implementacion PostgreSQL del puerto TokensVotoRepo.
 * COMO FUNCIONA: 1) guarda el Ejecutor (pool). 2) metodos de escritura del paso 2 reciben `tx`.
 * RECIBE: un Ejecutor (pool) / DEVUELVE: instancia para VotosService.
 * SI QUIERES CAMBIAR: la interfaz esta en domain/puertos.ts (TokensVotoRepo); el cableado, en contenedor.ts.
 */
export class TokensVotoRepositorio implements TokensVotoRepo {
  constructor(private readonly db: Ejecutor) {}

  /**
   * [TOKEN DE VOTO] [SQL] crear: guarda el token emitido (solo su hash SHA-256, nunca el token en claro).
   * COMO FUNCIONA: INSERT en `tokens_voto`. `token_hash` es unique (evita colisiones) y la tabla guarda
   *   la huella hasheada, el hash de IP, el puntaje de riesgo y `vence_at`. No usa transaccion propia:
   *   es una sola sentencia.
   * RECIBE: { encuestaId, tokenHash, huellaHash, ipHash, puntajeRiesgo, venceAt } / DEVUELVE: void.
   * SI QUIERES CAMBIAR: quien genera el token y su vigencia es VotosService.solicitarToken.
   */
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

  /**
   * [BLOQUEO PESIMISTA] [SQL] bloquearPorHash: lee el token y lo bloquea hasta el COMMIT.
   * COMO FUNCIONA: SELECT ... WHERE token_hash = $1 AND encuesta_id = $2 FOR UPDATE (aprovecha el unique de
   *   token_hash). Dos peticiones con el mismo token no pueden usarlo a la vez: la segunda espera y lo
   *   encuentra ya usado (=> 409 TOKEN_USADO). Filtrar tambien por encuesta_id impide usar un token de otra encuesta.
   * RECIBE: tx (obligatorio), encuestaId, tokenHash / DEVUELVE: TokenVoto o null.
   * SI QUIERES CAMBIAR: las validaciones del token (usado, vencido, otra huella) estan en VotosService.votar.
   */
  async bloquearPorHash(tx: Ejecutor, encuestaId: string, tokenHash: string): Promise<TokenVoto | null> {
    const { rows } = await tx.query<TokenVoto>(
      `SELECT id, encuesta_id, huella_hash, puntaje_riesgo, vence_at, usado_at FROM tokens_voto
       WHERE token_hash = $1 AND encuesta_id = $2 FOR UPDATE`,
      [tokenHash, encuestaId],
    );
    return rows[0] ?? null;
  }

  /**
   * [TOKEN DE VOTO] [SQL] marcarUsado: pone usado_at = now() para que el token no sirva otra vez.
   * COMO FUNCIONA: UPDATE por id dentro de la transaccion del voto; si algo falla despues, el ROLLBACK
   *   lo deja sin usar.
   * RECIBE: tx, id del token / DEVUELVE: void.
   */
  async marcarUsado(tx: Ejecutor, id: string): Promise<void> {
    await tx.query('UPDATE tokens_voto SET usado_at = now() WHERE id = $1', [id]);
  }

  /**
   * [COLA ASINCRONA] [SQL] eliminarVencidos: limpieza de tokens que nunca se usaron y vencieron hace mas de 1 hora.
   * COMO FUNCIONA: DELETE ... WHERE usado_at IS NULL AND vence_at < now() - interval '1 hour'; coincide con el
   *   indice parcial tokens_voto_vencimiento (migracion 001). Los usados se conservan porque `votos` los referencia.
   * RECIBE: nada / DEVUELVE: cuantas filas borro.
   * SI QUIERES CAMBIAR: lo ejecuta contenedor.ts:programarLimpieza (cada 15 min desde server.ts).
   */
  async eliminarVencidos(): Promise<number> {
    const { rowCount } = await this.db.query(
      `DELETE FROM tokens_voto WHERE usado_at IS NULL AND vence_at < now() - interval '1 hour'`,
    );
    return rowCount ?? 0;
  }
}
