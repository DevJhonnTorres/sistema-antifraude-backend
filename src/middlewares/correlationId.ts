// =====================================================================
// [CORRELATION ID] [LOGS] Identificador unico por peticion
// - Si el cliente manda x-correlation-id valido, se reutiliza (trazabilidad
//   de punta a punta con el frontend); si no, se genera uno nuevo.
// - Se devuelve en la respuesta y queda en cada log y registro de auditoria.
//
// QUE HACE: le pone una "etiqueta de rastreo" a cada peticion y escribe una
// linea de log al terminar con metodo, ruta, estado y duracion.
// COMO FUNCIONA:
//   1) Lee el header x-correlation-id; si cumple FORMATO_VALIDO lo reutiliza,
//      si no genera un UUID (randomUUID).
//   2) Lo guarda en req.correlationId y lo devuelve en el header de respuesta.
//   3) Abre el contexto `almacenContexto.run(...)`: el logger y la auditoria
//      lo leen sin que nadie lo pase como parametro (utils/contexto.ts).
//   4) Al evento 'finish' de la respuesta registra '[LOGS] peticion' con el
//      nivel segun el estado (>=500 error, >=400 warn, resto info).
// QUIEN LO USA: src/app.ts (primer middleware global). Lo leen
//   middlewares/errores.ts (lo incluye en cada error), utils/logger.ts y
//   services/auditoria.service.ts. CORS lo expone en app.ts (exposedHeaders).
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar el formato aceptado del id del cliente -> la expresion
//     `FORMATO_VALIDO` (hoy 8 a 64 letras, numeros o guion).
//   - Para cambiar el nombre del header -> 'x-correlation-id' aqui (get y
//     setHeader), en `exposedHeaders` de src/app.ts y en el cliente HTTP del frontend.
//   - Para cambiar el formato o campos del log de cada peticion -> el objeto de
//     `logger[nivel]('[LOGS] peticion', {...})` aqui.
//   - Para NO registrar ciertas rutas (ej. un healthcheck) -> agrega un `if`
//     antes de `res.on('finish', ...)`.
// =====================================================================
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { almacenContexto } from '../utils/contexto.js';
import { logger } from '../utils/logger.js';

/** [CORRELATION ID] FORMATO_VALIDO: solo letras, numeros y guion, de 8 a 64 caracteres (evita inyectar basura o saltos de linea en los logs). */
const FORMATO_VALIDO = /^[A-Za-z0-9-]{8,64}$/;

/**
 * [CORRELATION ID] correlationId: middleware global de trazabilidad.
 * RECIBE: req, res, next (Express). DEVUELVE: nada; asigna req.correlationId y el header de respuesta.
 * SI QUIERES CAMBIAR: ver la receta del encabezado (formato, header, campos del log).
 */
export const correlationId = (req: Request, res: Response, next: NextFunction): void => {
  // [CORRELATION ID] reutiliza el del cliente solo si tiene formato valido
  const recibido = req.get('x-correlation-id');
  const id = recibido && FORMATO_VALIDO.test(recibido) ? recibido : randomUUID();
  req.correlationId = id;
  res.setHeader('x-correlation-id', id);

  almacenContexto.run({ correlationId: id }, () => {
    const inicio = process.hrtime.bigint();
    // [LOGS] una linea por peticion al terminar, con estado y duracion
    res.on('finish', () => {
      const duracionMs = Number(process.hrtime.bigint() - inicio) / 1e6;
      const nivel = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      // [CORRELATION ID] el evento 'finish' puede perder el contexto, por eso se reabre con el mismo id
      almacenContexto.run({ correlationId: id }, () =>
        logger[nivel]('[LOGS] peticion', {
          metodo: req.method,
          ruta: req.originalUrl,
          estado: res.statusCode,
          duracionMs: Math.round(duracionMs * 10) / 10,
        }),
      );
    });
    next();
  });
};
