// =====================================================================
// [CORRELATION ID] [LOGS] Identificador unico por peticion
// - Si el cliente manda x-correlation-id valido, se reutiliza (trazabilidad
//   de punta a punta con el frontend); si no, se genera uno nuevo.
// - Se devuelve en la respuesta y queda en cada log y registro de auditoria.
// =====================================================================
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { almacenContexto } from '../utils/contexto.js';
import { logger } from '../utils/logger.js';

const FORMATO_VALIDO = /^[A-Za-z0-9-]{8,64}$/;

export const correlationId = (req: Request, res: Response, next: NextFunction): void => {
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
