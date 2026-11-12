// =====================================================================
// [TIPOS] Campos extra que nuestros middlewares agregan a la peticion
// =====================================================================
import type { EncuestaConPreguntas, UsuarioAutenticado } from '../domain/tipos.js';

declare global {
  namespace Express {
    interface Request {
      // [AUTENTICACION] lo pone el middleware autenticar
      usuario?: UsuarioAutenticado;
      // [PROPIEDAD DEL RECURSO] lo pone el middleware cargarEncuestaPropia
      encuesta?: EncuestaConPreguntas;
      // [CORRELATION ID] lo pone el middleware correlationId
      correlationId?: string;
    }
  }
}

export {};
