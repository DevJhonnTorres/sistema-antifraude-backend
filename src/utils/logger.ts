// =====================================================================
// [LOGS] [CORRELATION ID] Logger estructurado en JSON (una linea por evento)
// Cada linea incluye el correlationId de la peticion actual, asi se puede
// seguir una peticion completa con: grep <correlation-id>
//
// QUE HACE: escribe eventos como una linea JSON { fecha, nivel, mensaje,
// correlationId, ...extra } en stdout (info/debug) o stderr (warn/error).
// COMO FUNCIONA:
//   1) `nivelMinimo()` lee LOG_LEVEL (default info; en NODE_ENV=test solo 'error').
//   2) `escribir` descarta el evento si su peso es menor al nivel minimo.
//   3) Arma el JSON, agrega el correlationId (utils/contexto.ts) y lo imprime.
//   4) `logger.debug/info/warn/error(mensaje, extra?)` son los atajos publicos.
// QUIEN LO USA: casi todo el backend (config/db.ts, utils/cola.ts, servidor,
//   middlewares/correlationId.ts y errores.ts, servicios).
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar el nivel de detalle -> variable LOG_LEVEL en .env
//     (debug | info | warn | error); no hace falta tocar codigo.
//   - Para cambiar el formato de los logs (ej. texto en vez de JSON, o otro
//     nombre de campo) -> edita el objeto de `JSON.stringify` en `escribir`.
//   - Para enviar los logs a un servicio externo -> en `escribir`, ademas de
//     process.stdout/stderr, llama a tu cliente (Datadog, etc.).
//   - Para agregar un dato fijo a todas las lineas (ej. nombre del servicio)
//     -> agregalo en el objeto de `escribir`, antes de `...extra`.
//   - NO importes config/env.ts aqui: env.ts y db.ts importan este logger y se
//     crearia un import circular (por eso se lee process.env directo).
// =====================================================================
import { correlationIdActual } from './contexto.js';

/** [LOGS] Nivel: niveles de log permitidos, de menos a mas grave. */
type Nivel = 'debug' | 'info' | 'warn' | 'error';

/** [LOGS] PESO: orden numerico de gravedad para comparar contra el nivel minimo. */
const PESO: Record<Nivel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * [LOGS] nivelMinimo: nivel minimo que se imprime.
 * COMO FUNCIONA: 1) lee LOG_LEVEL 2) en pruebas (NODE_ENV=test) sin LOG_LEVEL => 'error' para no ensuciar la salida
 *   3) valor invalido => 'info'. Se evalua en cada llamada (permite cambiarlo en pruebas).
 */
// [LOGS] se lee directo de process.env para no depender de config/env (evita import circular)
const nivelMinimo = (): Nivel => {
  const nivel = process.env.LOG_LEVEL;
  if (process.env.NODE_ENV === 'test' && !nivel) return 'error';
  return nivel === 'debug' || nivel === 'info' || nivel === 'warn' || nivel === 'error' ? nivel : 'info';
};

/**
 * [LOGS] escribir: imprime una linea JSON si el nivel alcanza el minimo.
 * RECIBE: nivel, mensaje, extra (campos adicionales). warn/error van a stderr; debug/info a stdout.
 * SI QUIERES CAMBIAR: el formato de salida -> el objeto de JSON.stringify.
 */
const escribir = (nivel: Nivel, mensaje: string, extra: Record<string, unknown> = {}): void => {
  if (PESO[nivel] < PESO[nivelMinimo()]) return;
  const linea = JSON.stringify({
    fecha: new Date().toISOString(),
    nivel,
    mensaje,
    correlationId: correlationIdActual(),
    ...extra,
  });
  if (nivel === 'error' || nivel === 'warn') process.stderr.write(`${linea}\n`);
  else process.stdout.write(`${linea}\n`);
};

/**
 * [LOGS] logger: API publica. Uso: logger.info('mensaje', { campo: valor }).
 * Convencion del proyecto: empezar el mensaje con la etiqueta, ej. '[TRANSACCION] ...'.
 */
export const logger = {
  debug: (mensaje: string, extra?: Record<string, unknown>): void => escribir('debug', mensaje, extra),
  info: (mensaje: string, extra?: Record<string, unknown>): void => escribir('info', mensaje, extra),
  warn: (mensaje: string, extra?: Record<string, unknown>): void => escribir('warn', mensaje, extra),
  error: (mensaje: string, extra?: Record<string, unknown>): void => escribir('error', mensaje, extra),
};
