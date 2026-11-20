// =====================================================================
// [BASE DE DATOS] [TRANSACCION] Pool de conexiones a PostgreSQL y helper de transacciones
//
// QUE HACE: crea UNA sola piscina de conexiones (pool) a PostgreSQL y expone
// el `transaccionador`, que ejecuta funciones dentro de BEGIN/COMMIT con
// reintentos cuando PostgreSQL detecta un conflicto de concurrencia.
// COMO FUNCIONA:
//   1) `pool` se crea con DATABASE_URL (config/env.ts) y maximo 10 conexiones.
//   2) `transaccionador.ejecutar(fn, opciones)` toma una conexion, hace
//      BEGIN ISOLATION LEVEL <aislamiento>, corre `fn(cliente)` y hace COMMIT.
//   3) Si `fn` lanza error: ROLLBACK. Si el codigo es 40001 (serialization_failure)
//      o 40P01 (deadlock_detected) y quedan reintentos, espera (backoff
//      exponencial + azar) y vuelve a intentar; si no, relanza el error.
//   4) Siempre libera la conexion al pool (finally).
// QUIEN LO USA: src/contenedor.ts (inyecta `pool` y `transaccionador` en
//   repositorios y servicios), src/database/migrar.ts y crearAdmin.ts (pool),
//   src/services/votos.service.ts (usa `codigoPg` para detectar el 23505).
//   El tipo `Transaccionador` esta definido en src/domain/puertos.ts.
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar el maximo de conexiones del pool -> edita `max: 10` en
//     `new Pool(...)`. En Vercel (serverless) cada instancia crea su pool;
//     revisa el limite de conexiones de tu base antes de subirlo.
//   - Para cambiar la base de datos a la que se conecta -> NO edites este
//     archivo: cambia DATABASE_URL en .env (default definido en config/env.ts).
//   - Para cambiar cuantas veces se reintenta por defecto o la espera ->
//     edita `reintentos = 3` y la formula `20 * 2 ** intento` en `ejecutar`.
//     Un servicio puede pasar su propio valor (ej: votos.service.ts usa
//     { aislamiento: 'SERIALIZABLE', reintentos: 5 }).
//   - Para soportar otro nivel de aislamiento -> amplia el tipo
//     `NivelAislamiento` en src/domain/puertos.ts (aqui se interpola tal cual).
//   - Para reintentar tambien otro error de PostgreSQL -> agrega su codigo
//     a `CODIGOS_REINTENTABLES`.
// =====================================================================
import pg from 'pg';
import { env } from './env.js';
import type { Ejecutor, NivelAislamiento, Transaccionador } from '../domain/puertos.js';
import { logger } from '../utils/logger.js';

const { Pool } = pg;

/**
 * [BASE DE DATOS] pool: piscina de conexiones compartida por toda la API.
 * COMO FUNCIONA: 1) se conecta con DATABASE_URL 2) mantiene hasta 10 conexiones abiertas.
 * SI QUIERES CAMBIAR: el tamanio -> `max` aqui; la URL -> DATABASE_URL en .env / config/env.ts.
 */
// [BASE DE DATOS] una sola conexion compartida por toda la API
export const pool = new Pool({ connectionString: env.DATABASE_URL, max: 10 });

// [LOGS] un error en una conexion ociosa no debe tumbar el proceso: solo se registra
pool.on('error', (err) => logger.error('[BASE DE DATOS] error inesperado en el pool', { error: err.message }));

/**
 * [TRANSACCION] CODIGOS_REINTENTABLES: codigos SQLSTATE de PostgreSQL que son conflictos de concurrencia.
 * 40001 = serialization_failure (SERIALIZABLE), 40P01 = deadlock_detected.
 * SI QUIERES CAMBIAR: agrega el codigo al Set (lista en la doc de PostgreSQL "Appendix A").
 */
// [TRANSACCION] codigos de PostgreSQL que indican conflicto de concurrencia y se pueden reintentar
const CODIGOS_REINTENTABLES = new Set(['40001', '40P01']); // serialization_failure, deadlock_detected

/** [TRANSACCION] esperar: pausa asincrona de `ms` milisegundos (se usa entre reintentos). */
const esperar = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * [BASE DE DATOS] codigoPg: extrae el codigo SQLSTATE de un error de `pg` (ej: '23505' = unica violada).
 * RECIBE: cualquier valor lanzado (unknown). DEVUELVE: el codigo como texto, o undefined si no es un error de pg.
 * QUIEN LO USA: este mismo archivo y src/services/votos.service.ts (detecta el voto duplicado).
 */
const codigoPg = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;

// ---------------------------------------------------------------------
// [TRANSACCION] Ejecuta fn dentro de BEGIN/COMMIT con el aislamiento pedido.
// Si PostgreSQL aborta por conflicto (SERIALIZABLE), reintenta con espera
// exponencial. Si fn lanza error, se hace ROLLBACK.
// ---------------------------------------------------------------------
/**
 * [TRANSACCION] transaccionador.ejecutar: corre `fn` en una transaccion con reintentos.
 * COMO FUNCIONA: 1) pide conexion al pool 2) BEGIN con el aislamiento 3) fn(cliente) 4) COMMIT
 *   5) en error: ROLLBACK y, si el codigo es reintentable y quedan intentos, espera y repite.
 * RECIBE: fn (recibe el `Ejecutor` transaccional), { aislamiento = 'READ COMMITTED', reintentos = 3 }.
 * DEVUELVE: lo que devuelva fn. LANZA: el error original de fn (o de PostgreSQL) al agotar reintentos.
 * SI QUIERES CAMBIAR: aislamiento/reintentos por caso de uso -> en el servicio que llama
 *   (src/services/*.service.ts); los valores por defecto -> aqui, en los parametros desestructurados.
 */
export const transaccionador: Transaccionador = {
  async ejecutar<T>(
    fn: (tx: Ejecutor) => Promise<T>,
    { aislamiento = 'READ COMMITTED', reintentos = 3 }: { aislamiento?: NivelAislamiento; reintentos?: number } = {},
  ): Promise<T> {
    for (let intento = 0; ; intento += 1) {
      const cliente = await pool.connect();
      try {
        // [TRANSACCION] el nivel de aislamiento se fija al abrir la transaccion
        await cliente.query(`BEGIN ISOLATION LEVEL ${aislamiento}`);
        const resultado = await fn(cliente);
        await cliente.query('COMMIT');
        return resultado;
      } catch (err) {
        // [TRANSACCION] cualquier error deshace todo lo hecho dentro de fn
        await cliente.query('ROLLBACK').catch(() => undefined);
        const codigo = codigoPg(err);
        if (codigo && CODIGOS_REINTENTABLES.has(codigo) && intento < reintentos) {
          logger.warn('[TRANSACCION] conflicto de concurrencia, reintentando', { intento: intento + 1, codigo });
          // [TRANSACCION] backoff exponencial con "jitter" (azar) para que dos transacciones no choquen otra vez
          await esperar(20 * 2 ** intento + Math.random() * 20);
          continue;
        }
        throw err;
      } finally {
        // [BASE DE DATOS] siempre devolver la conexion al pool, haya error o no
        cliente.release();
      }
    }
  },
};

export { codigoPg };
