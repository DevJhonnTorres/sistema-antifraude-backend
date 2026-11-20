// =====================================================================
// [CONFIGURACION] [RESILIENCIA] Arranque del servidor HTTP (desarrollo y servidor propio)
// En Vercel no se usa este archivo: se usa api/index.js
//
// QUE HACE: abre el puerto, programa la limpieza periodica y se apaga de forma
// ordenada cuando recibe SIGTERM/SIGINT.
// COMO FUNCIONA:
//   1) `app.listen(env.PORT)` levanta la API (app.ts) en http://localhost:PORT/api.
//   2) `programarLimpieza()` se ejecuta al inicio y cada 15 minutos (borra
//      tokens de voto y sesiones vencidas por la cola de mantenimiento).
//   3) `apagar(senal)`: deja de aceptar peticiones, espera a que termine la
//      auditoria pendiente (`colaAuditoria.drenar()`), cierra el pool de BD y
//      sale; si tarda mas de 10 s fuerza la salida con codigo 1.
//   4) `unhandledRejection` registra promesas rechazadas sin manejar.
// QUIEN LO USA: `npm run dev` (tsx watch src/server.ts) y `npm start` (node dist/server.js).
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar el puerto -> variable PORT en .env (config/env.ts).
//   - Para cambiar cada cuanto se limpian tokens/sesiones vencidas -> el
//     `15 * 60 * 1000` del setInterval; lo que se limpia esta en
//     `programarLimpieza` de src/contenedor.ts.
//   - Para dar mas tiempo al apagado ordenado -> el `10_000` del setTimeout de `apagar`.
//   - Para esperar otra cola o recurso al apagar -> agrega su `drenar()`/cierre dentro de `apagar`.
//   - Para registrar otra senal del sistema -> agrega `process.on('SENAL', ...)` abajo.
// =====================================================================
import { app } from './app.js';
import { env } from './config/env.js';
import { pool } from './config/db.js';
import { colaAuditoria, programarLimpieza } from './contenedor.js';
import { logger } from './utils/logger.js';

const servidor = app.listen(env.PORT, () => {
  logger.info(`API escuchando en http://localhost:${env.PORT}/api`);
});

// [COLA ASINCRONA] limpieza de tokens y sesiones vencidas cada 15 minutos
programarLimpieza();
setInterval(programarLimpieza, 15 * 60 * 1000).unref();

/**
 * [RESILIENCIA] apagar: apagado ordenado del servidor.
 * COMO FUNCIONA: 1) servidor.close deja de aceptar conexiones nuevas 2) drena la cola de auditoria (no se pierden registros)
 *   3) cierra el pool de PostgreSQL 4) process.exit(0). Un temporizador de 10 s fuerza la salida (codigo 1) si algo se cuelga.
 * RECIBE: nombre de la senal (para el log).
 */
// [RESILIENCIA] apagado ordenado: deja de aceptar peticiones, termina la auditoria pendiente y cierra la BD
const apagar = (senal: string): void => {
  logger.info('Apagando servidor', { senal });
  servidor.close(() => {
    void colaAuditoria
      .drenar()
      .then(() => pool.end())
      .finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};

process.on('SIGTERM', () => apagar('SIGTERM'));
process.on('SIGINT', () => apagar('SIGINT'));

// [ERRORES] ultimo recurso: registrar errores no capturados
process.on('unhandledRejection', (razon) => {
  logger.error('[ERRORES] promesa rechazada sin manejar', {
    error: razon instanceof Error ? razon.message : String(razon),
  });
});
