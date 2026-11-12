// =====================================================================
// [ERRORES] Error de la aplicacion con codigo HTTP
// El errorHandler global lo convierte en la respuesta JSON correcta.
// =====================================================================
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

// [ERRORES] atajos para los casos mas comunes
export const noAutorizado = (msg = 'No autorizado'): AppError => new AppError(msg, 401, 'NO_AUTORIZADO');
export const prohibido = (msg = 'No tienes permiso para esta accion'): AppError => new AppError(msg, 403, 'PROHIBIDO');
export const noEncontrado = (msg = 'Recurso no encontrado'): AppError => new AppError(msg, 404, 'NO_ENCONTRADO');
export const conflicto = (msg: string, codigo = 'CONFLICTO'): AppError => new AppError(msg, 409, codigo);
