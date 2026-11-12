// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] [TOKEN REFRESCO] Sesiones de admin
// =====================================================================
import type { Ejecutor, SesionesRepo } from '../domain/puertos.js';
import type { Sesion } from '../domain/tipos.js';

export class SesionesRepositorio implements SesionesRepo {
  constructor(private readonly db: Ejecutor) {}

  async crear(
    tx: Ejecutor,
    datos: { adminId: string; familiaId: string; tokenHash: string; venceAt: Date; ipHash: string | null },
  ): Promise<Sesion> {
    const { rows } = await tx.query<Sesion>(
      `INSERT INTO sesiones (admin_id, familia_id, token_hash, vence_at, ip_hash)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [datos.adminId, datos.familiaId, datos.tokenHash, datos.venceAt, datos.ipHash],
    );
    const sesion = rows[0];
    if (!sesion) throw new Error('No se pudo crear la sesion');
    return sesion;
  }

  // [BLOQUEO PESIMISTA] FOR UPDATE: si llegan dos refresh con el mismo token a la vez,
  // el segundo espera al primero y vera la sesion ya rotada (=> reuso detectado)
  async buscarPorHashParaActualizar(tx: Ejecutor, tokenHash: string): Promise<Sesion | null> {
    const { rows } = await tx.query<Sesion>('SELECT * FROM sesiones WHERE token_hash = $1 FOR UPDATE', [tokenHash]);
    return rows[0] ?? null;
  }

  async buscarPorId(id: string): Promise<Sesion | null> {
    const { rows } = await this.db.query<Sesion>('SELECT * FROM sesiones WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  async revocar(tx: Ejecutor, id: string, motivo: string, reemplazadaPor?: string): Promise<void> {
    await tx.query(
      `UPDATE sesiones SET revocada_at = now(), motivo_revocacion = $2, reemplazada_por = $3
       WHERE id = $1 AND revocada_at IS NULL`,
      [id, motivo, reemplazadaPor ?? null],
    );
  }

  async revocarFamilia(tx: Ejecutor, familiaId: string, motivo: string): Promise<number> {
    const { rowCount } = await tx.query(
      `UPDATE sesiones SET revocada_at = COALESCE(revocada_at, now()), motivo_revocacion = $2
       WHERE familia_id = $1 AND (revocada_at IS NULL OR motivo_revocacion = 'rotado')`,
      [familiaId, motivo],
    );
    return rowCount ?? 0;
  }

  // [TOKEN REFRESCO] revocacion de sesiones concurrentes: cierra todas las sesiones abiertas del admin
  // (tambien las ya rotadas, para que sus access tokens dejen de servir de inmediato)
  async revocarTodasDelAdmin(tx: Ejecutor, adminId: string, motivo: string): Promise<number> {
    const { rowCount } = await tx.query(
      `UPDATE sesiones SET revocada_at = COALESCE(revocada_at, now()), motivo_revocacion = $2
       WHERE admin_id = $1 AND (revocada_at IS NULL OR motivo_revocacion = 'rotado')`,
      [adminId, motivo],
    );
    return rowCount ?? 0;
  }

  // [COLA ASINCRONA] limpieza: borra sesiones vencidas hace mas de 1 dia
  async eliminarVencidas(): Promise<number> {
    const { rowCount } = await this.db.query(`DELETE FROM sesiones WHERE vence_at < now() - interval '1 day'`);
    return rowCount ?? 0;
  }
}
