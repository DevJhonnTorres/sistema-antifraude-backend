// =====================================================================
// [ERRORES] [VALIDACION] Manejo global de excepciones
// Todo error (lanzado en cualquier capa) termina aqui y se responde con:
//   { error: "mensaje", codigo: "CODIGO", correlationId: "..." }
// Los errores 500 no revelan detalles internos al cliente, solo al log.
//
// QUE HACE: convierte cualquier error en una respuesta JSON uniforme y evita
// filtrar detalles internos (stack, SQL) al cliente.
// COMO FUNCIONA (en orden dentro de `manejadorErrores`):
//   1) ZodError (datos invalidos)        => 400 VALIDACION con `detalles` por campo.
//   2) JSON mal formado en el cuerpo     => 400 JSON_INVALIDO.
//   3) AppError (utils/AppError.ts)      => su statusCode y codigo (si es 5xx tambien se loguea).
//   4) Cualquier otro (bug inesperado)   => 500 ERROR_INTERNO + log con stack.
//   `rutaNoEncontrada` genera un AppError 404 RUTA_NO_ENCONTRADA para rutas inexistentes.
// QUIEN LO USA: src/app.ts los registra AL FINAL (`app.use(rutaNoEncontrada)` y
//   `app.use(manejadorErrores)`). Reciben errores de controladores, servicios y
//   middlewares (Express 5 tambien captura rechazos de funciones async).
// SI QUIERES CAMBIAR ALGO:
//   - Para agregar un tipo de error nuevo con su propia respuesta (ej. errores
//     de una libreria) -> agrega un `if (err instanceof MiError)` ANTES del
//     bloque final de 500 en `manejadorErrores`.
//   - Para cambiar el formato de la respuesta de error -> los objetos de
//     `res.status(...).json({...})` aqui; el frontend (cliente HTTP) lee
//     `error`, `codigo`, `detalles` y `correlationId`.
//   - Para agregar un codigo de error de negocio -> NO es aqui: lanza
//     `new AppError(msg, status, 'CODIGO')` en el servicio (utils/AppError.ts).
//   - Para cambiar el mensaje del 404 -> el texto en `rutaNoEncontrada`.
// =====================================================================
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

/**
 * [ERRORES] rutaNoEncontrada: middleware de "ninguna ruta coincidio".
 * COMO FUNCIONA: crea un AppError 404 RUTA_NO_ENCONTRADA y lo pasa a `manejadorErrores` con next(err).
 */
// [ERRORES] ruta que no existe => 404
export const rutaNoEncontrada: RequestHandler = (req, _res, next) => {
  next(new AppError(`Ruta no encontrada: ${req.method} ${req.originalUrl}`, 404, 'RUTA_NO_ENCONTRADA'));
};

/**
 * [ERRORES] esErrorJsonMalFormado: true si el error lo produjo express.json() al no poder parsear el cuerpo
 * (SyntaxError con type 'entity.parse.failed').
 */
const esErrorJsonMalFormado = (err: unknown): boolean =>
  err instanceof SyntaxError && 'type' in err && err.type === 'entity.parse.failed';

/**
 * [ERRORES] manejadorErrores: manejador global (4 parametros = Express lo reconoce como middleware de errores).
 * RECIBE: err (cualquier cosa lanzada), req, res. DEVUELVE: nada; responde { error, codigo, correlationId }
 *   (y `detalles` en validaciones). Ver el orden de casos en el encabezado.
 * SI QUIERES CAMBIAR: el formato -> los `res.status().json()` de abajo; el logging -> las llamadas a `logger.error`.
 */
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

  // [ERRORES] cuerpo de la peticion con JSON roto
  if (esErrorJsonMalFormado(err)) {
    res.status(400).json({ error: 'El cuerpo no es un JSON valido', codigo: 'JSON_INVALIDO', correlationId });
    return;
  }

  // [ERRORES] errores esperados de negocio: se responde su mensaje y codigo tal cual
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
