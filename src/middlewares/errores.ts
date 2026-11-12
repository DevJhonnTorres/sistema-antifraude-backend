// =====================================================================
// [ERRORES] Manejo global de excepciones
// Todo error (lanzado en cualquier capa) termina aqui y se responde con:
//   { error: "mensaje", codigo: "CODIGO", correlationId: "..." }
// Los errores 500 no revelan detalles internos al cliente, solo al log.
// =====================================================================
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

// [ERRORES] ruta que no existe => 404
export const rutaNoEncontrada: RequestHandler = (req, _res, next) => {
  next(new AppError(`Ruta no encontrada: ${req.method} ${req.originalUrl}`, 404, 'RUTA_NO_ENCONTRADA'));
};

const esErrorJsonMalFormado = (err: unknown): boolean =>
  err instanceof SyntaxError && 'type' in err && err.type === 'entity.parse.failed';

export const manejadorErrores: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  const correlationId = req.correlationId ?? null;

  // [VALIDACION] datos que no cumplen el esquema Zod
  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'Datos no validos',
      codigo: 'VALIDACION',
      detalles: err.issues.map((i) => ({ campo: i.path.join('.'), mensaje: i.message })),
      correlationId,
    });
    return;
  }

  if (esErrorJsonMalFormado(err)) {
    res.status(400).json({ error: 'El cuerpo no es un JSON valido', codigo: 'JSON_INVALIDO', correlationId });
    return;
  }

  if (err instanceof AppError) {
    if (err.statusCode >= 500) logger.error('[ERRORES] error de aplicacion', { error: err.message });
    res.status(err.statusCode).json({ error: err.message, codigo: err.codigo, correlationId });
    return;
  }

  // [ERRORES] error inesperado: se registra completo pero al cliente solo va un mensaje generico
  logger.error('[ERRORES] error no controlado', {
    error: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  res.status(500).json({ error: 'Error interno del servidor', codigo: 'ERROR_INTERNO', correlationId });
};
