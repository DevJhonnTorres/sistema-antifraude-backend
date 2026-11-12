// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] [AUDITORIA] Bitacora encadenada
// =====================================================================
import type { Pool } from 'pg';
import type { AuditoriaRepo } from '../domain/puertos.js';
import type { FiltroAuditoria, NuevoRegistroAuditoria, RegistroAuditoria } from '../domain/tipos.js';
import { calcularHashAuditoria, HASH_GENESIS } from '../domain/cadenaAuditoria.js';

// [BLOQUEO PESIMISTA] numero fijo para el candado de la cadena de auditoria
const CANDADO_AUDITORIA = 734_001;

export class AuditoriaRepositorio implements AuditoriaRepo {
  constructor(private readonly pool: Pool) {}

  // ---------------------------------------------------------------------
  // [AUDITORIA] [TRANSACCION] inserta un registro enlazado al anterior.
  // pg_advisory_xact_lock asegura que dos inserciones no lean el mismo
  // "ultimo hash" a la vez (si no, la cadena se bifurcaria).
  // ---------------------------------------------------------------------
  async insertarEncadenado(registro: NuevoRegistroAuditoria): Promise<void> {
    const cliente = await this.pool.connect();
    try {
      await cliente.query('BEGIN');
      await cliente.query('SELECT pg_advisory_xact_lock($1)', [CANDADO_AUDITORIA]);
      const { rows } = await cliente.query<{ hash: string }>('SELECT hash FROM auditoria ORDER BY id DESC LIMIT 1');
      const hashAnterior = rows[0]?.hash ?? HASH_GENESIS;
      const creadoEn = new Date();
      const hash = calcularHashAuditoria(hashAnterior, { ...registro, creadoEn });

      await cliente.query(
        `INSERT INTO auditoria
           (created_at, accion, entidad, entidad_id, actor, actor_id, ip_hash, resultado, detalle, correlation_id, hash_anterior, hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          creadoEn,
          registro.accion,
          registro.entidad,
          registro.entidadId,
          registro.actor,
          registro.actorId,
          registro.ipHash,
          registro.resultado,
          JSON.stringify(registro.detalle),
          registro.correlationId,
          hashAnterior,
          hash,
        ],
      );
      await cliente.query('COMMIT');
    } catch (err) {
      await cliente.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      cliente.release();
    }
  }

  async listar({ accion, resultado, limite }: FiltroAuditoria): Promise<RegistroAuditoria[]> {
    const params: unknown[] = [];
    const where: string[] = [];
    if (accion) {
      params.push(accion);
      where.push(`accion = $${params.length}`);
    }
    if (resultado) {
      params.push(resultado);
      where.push(`resultado = $${params.length}`);
    }
    params.push(limite);
    const { rows } = await this.pool.query<RegistroAuditoria>(
      `SELECT * FROM auditoria ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY id DESC LIMIT $${params.length}`,
      params,
    );
    return rows;
  }

  // [AUDITORIA] recorre toda la bitacora en orden, por lotes de 500 (no carga todo en memoria)
  async *recorrerEnOrden(): AsyncGenerator<RegistroAuditoria[]> {
    let ultimoId = '0';
    for (;;) {
      const { rows } = await this.pool.query<RegistroAuditoria>(
        'SELECT * FROM auditoria WHERE id > $1 ORDER BY id ASC LIMIT 500',
        [ultimoId],
      );
      if (rows.length === 0) return;
      yield rows;
      ultimoId = rows[rows.length - 1]?.id ?? ultimoId;
    }
  }
}
