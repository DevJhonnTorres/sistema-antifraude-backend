// =====================================================================
// [BASE DE DATOS] Pool de conexiones a PostgreSQL y helper de transacciones
// =====================================================================
import pg from 'pg';
import { env } from './env.js';
import type { Ejecutor, NivelAislamiento, Transaccionador } from '../domain/puertos.js';
import { logger } from '../utils/logger.js';

const { Pool } = pg;

// [BASE DE DATOS] una sola conexion compartida por toda la API
export const pool = new Pool({ connectionString: env.DATABASE_URL, max: 10 });

pool.on('error', (err) => logger.error('[BASE DE DATOS] error inesperado en el pool', { error: err.message }));

// [TRANSACCION] codigos de PostgreSQL que indican conflicto de concurrencia y se pueden reintentar
const CODIGOS_REINTENTABLES = new Set(['40001', '40P01']); // serialization_failure, deadlock_detected

const esperar = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const codigoPg = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;

// ---------------------------------------------------------------------
// [TRANSACCION] Ejecuta fn dentro de BEGIN/COMMIT con el aislamiento pedido.
// Si PostgreSQL aborta por conflicto (SERIALIZABLE), reintenta con espera
// exponencial. Si fn lanza error, se hace ROLLBACK.
// ---------------------------------------------------------------------
export const transaccionador: Transaccionador = {
  async ejecutar<T>(
    fn: (tx: Ejecutor) => Promise<T>,
    { aislamiento = 'READ COMMITTED', reintentos = 3 }: { aislamiento?: NivelAislamiento; reintentos?: number } = {},
  ): Promise<T> {
    for (let intento = 0; ; intento += 1) {
      const cliente = await pool.connect();
      try {
        await cliente.query(`BEGIN ISOLATION LEVEL ${aislamiento}`);
        const resultado = await fn(cliente);
        await cliente.query('COMMIT');
        return resultado;
      } catch (err) {
        await cliente.query('ROLLBACK').catch(() => undefined);
        const codigo = codigoPg(err);
        if (codigo && CODIGOS_REINTENTABLES.has(codigo) && intento < reintentos) {
          logger.warn('[TRANSACCION] conflicto de concurrencia, reintentando', { intento: intento + 1, codigo });
          await esperar(20 * 2 ** intento + Math.random() * 20);
          continue;
        }
        throw err;
      } finally {
        cliente.release();
      }
    }
  },
};

export { codigoPg };
