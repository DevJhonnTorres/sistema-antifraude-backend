// =====================================================================
// [TIPOS] Campos extra que nuestros middlewares agregan a la peticion
//
// QUE HACE: le dice a TypeScript que `req` (Express Request) puede tener
// `usuario`, `encuesta` y `correlationId`, para poder usarlos sin `as any`.
// COMO FUNCIONA:
//   1) `declare global { namespace Express { interface Request {...} } }` amplia
//      el tipo Request de Express (declaration merging).
//   2) Los campos son opcionales (`?`) porque solo existen despues de que su
//      middleware corrio; por eso el codigo valida `if (!req.usuario)`.
//   3) Es solo tipos: no genera codigo en tiempo de ejecucion.
// QUIEN LO USA: lo toma TypeScript automaticamente (tsconfig). Los campos los
//   asignan middlewares/autenticacion.ts (usuario, encuesta) y
//   middlewares/correlationId.ts (correlationId); los leen controllers/*.ts y errores.ts.
// SI QUIERES CAMBIAR ALGO:
//   - Para que un middleware nuevo deje un dato en `req` -> agrega aqui el
//     campo opcional (con su tipo importado de domain/tipos.ts) y asignalo en
//     el middleware (src/middlewares/).
//   - Para cambiar la forma de `req.usuario` -> `UsuarioAutenticado` en
//     src/domain/tipos.ts y su construccion en utils/jwt.ts (`verificarAccessToken`).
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
