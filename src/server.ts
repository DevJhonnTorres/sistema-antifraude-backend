// =====================================================================
// [CONFIGURACION] Arranque del servidor HTTP (desarrollo y servidor propio)
// En Vercel no se usa este archivo: se usa api/index.js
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
