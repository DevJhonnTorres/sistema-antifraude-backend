// =====================================================================
// [ERRORES] Error de la aplicacion con codigo HTTP
// El errorHandler global lo convierte en la respuesta JSON correcta.
//
// QUE HACE: define `AppError` (un Error con status HTTP y codigo de texto) y
// atajos para los errores mas comunes (401, 403, 404, 409).
// COMO FUNCIONA:
//   1) Cualquier capa lanza `throw new AppError(mensaje, status, 'CODIGO')`
//      o un atajo como `noEncontrado()`.
//   2) Express 5 captura el error (tambien en funciones async).
//   3) `manejadorErrores` (middlewares/errores.ts) responde
//      { error, codigo, correlationId } con ese statusCode.
// QUIEN LO USA: services/*.service.ts, middlewares/autenticacion.ts,
//   middlewares/limitarPeticiones.ts, middlewares/errores.ts. El frontend
//   suele reaccionar al campo `codigo` (ej: 'YA_VOTO', 'LIMITE_PETICIONES').
// SI QUIERES CAMBIAR ALGO:
//   - Para agregar un codigo de error nuevo -> lanza
//     `new AppError('mensaje', 4xx, 'MI_CODIGO')` desde el servicio; no hay
//     lista central. Si el frontend debe tratarlo, agregalo tambien alli.
//   - Para agregar un atajo nuevo (ej: 429 o 410) -> copia el patron de
//     `conflicto` al final de este archivo.
//   - Para cambiar el formato de la respuesta de error -> NO es aqui: edita
//     `manejadorErrores` en src/middlewares/errores.ts.
//   - Para cambiar un mensaje por defecto (ej. 'No autorizado') -> el
//     parametro `msg` del atajo correspondiente.
// =====================================================================
/**
 * [ERRORES] AppError: error con codigo HTTP (statusCode) y codigo de maquina (codigo).
 * RECIBE: message (para el usuario), statusCode (default 500), codigo (default 'ERROR').
 * Los 4xx se devuelven tal cual; los 5xx tambien se registran en el log (ver middlewares/errores.ts).
 */
export class AppError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 500,
    public readonly codigo: string = 'ERROR',
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/**
 * [ERRORES] atajos para los casos mas comunes (cada uno devuelve un AppError listo para `throw`):
 * noAutorizado = 401 NO_AUTORIZADO (sin sesion o token invalido), prohibido = 403 PROHIBIDO (sin permiso),
 * noEncontrado = 404 NO_ENCONTRADO, conflicto = 409 (codigo personalizable, default CONFLICTO).
 */
// [ERRORES] atajos para los casos mas comunes
export const noAutorizado = (msg = 'No autorizado'): AppError => new AppError(msg, 401, 'NO_AUTORIZADO');
export const prohibido = (msg = 'No tienes permiso para esta accion'): AppError => new AppError(msg, 403, 'PROHIBIDO');
export const noEncontrado = (msg = 'Recurso no encontrado'): AppError => new AppError(msg, 404, 'NO_ENCONTRADO');
export const conflicto = (msg: string, codigo = 'CONFLICTO'): AppError => new AppError(msg, 409, codigo);
