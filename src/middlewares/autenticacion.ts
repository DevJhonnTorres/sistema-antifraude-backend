// =====================================================================
// [AUTENTICACION] [ROLES Y PERMISOS] [PROPIEDAD DEL RECURSO] Middlewares de acceso
// Orden en una ruta de admin:
//   autenticar -> requierePermiso('x') -> cargarEncuestaPropia('x') -> controlador
//
// QUE HACE: protege las rutas de administracion en tres pasos: (1) quien eres
// (token valido y sesion activa), (2) que puede hacer tu rol, (3) si la
// encuesta concreta te pertenece.
// COMO FUNCIONA:
//   1) `crearAutenticar`: lee "Authorization: Bearer <jwt>", verifica el
//      token (utils/jwt.ts), comprueba que la sesion (sid) no este revocada y
//      deja `req.usuario`. Si falla => 401 NO_AUTORIZADO.
//   2) `requierePermiso(permiso)`: el rol del usuario debe tener el permiso
//      (domain/permisos.ts). Si no => 403 PROHIBIDO.
//   3) `crearCargarEncuestaPropia(...)(permiso)`: valida el :id, carga la
//      encuesta y comprueba propiedad/permiso; deja `req.encuesta`.
//   Las "crear..." son fabricas: reciben el servicio (inyeccion de dependencias)
//   y devuelven el middleware.
// QUIEN LO USA: src/routes/index.ts (`crearAutenticar(servicios.auth)`,
//   `crearCargarEncuestaPropia(servicios.encuestas)`, `requierePermiso('...')`).
//   Los campos req.usuario / req.encuesta estan tipados en src/types/express.d.ts.
// SI QUIERES CAMBIAR ALGO:
//   - Para proteger una ruta nueva -> en src/routes/index.ts escribe
//     `router.get('/admin/x', autenticar, requierePermiso('permiso'), controlador)`.
//   - Para exigir un permiso nuevo -> primero agregalo en domain/permisos.ts
//     (tipo `Permiso` + `PERMISOS_POR_ROL`) y en frontend/src/utils/permisos.ts.
//   - Para cambiar los mensajes de 401 -> los textos de `noAutorizado(...)` aqui
//     (utils/AppError.ts define el codigo NO_AUTORIZADO).
//   - Para aceptar el token por cookie en vez de header -> cambia la lectura de
//     `req.get('authorization')` en `crearAutenticar` (hoy la cookie solo guarda
//     el refresh token; ver controllers/auth.controller.ts).
//   - Para cambiar la duracion del token -> ACCESS_TOKEN_MINUTOS (config/env.ts), no aqui.
//   - Para agregar un middleware nuevo -> crea un archivo en src/middlewares/ y
//     usalo en la ruta (src/routes/index.ts) o globalmente en src/app.ts.
// =====================================================================
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Permiso } from '../domain/permisos.js';
import { tienePermiso } from '../domain/permisos.js';
import { idSchema } from '../schemas/index.js';
import type { AuthService } from '../services/auth.service.js';
import type { EncuestasService } from '../services/encuestas.service.js';
import { noAutorizado, prohibido } from '../utils/AppError.js';
import { verificarAccessToken } from '../utils/jwt.js';

// ---------------------------------------------------------------------
// [AUTENTICACION] [TOKEN ACCESO] exige "Authorization: Bearer <jwt>" valido
// y que la sesion de ese token no haya sido revocada
// ---------------------------------------------------------------------
/**
 * [AUTENTICACION] crearAutenticar: fabrica del middleware `autenticar`.
 * COMO FUNCIONA: 1) separa "Bearer" y el token del header 2) verificarAccessToken (firma, emisor, vencimiento)
 *   3) auth.sesionActiva(usuario): la sesion sigue vigente (logout/revocacion la invalida aunque el JWT no haya vencido)
 *   4) guarda el usuario en req.usuario y continua.
 * RECIBE: AuthService. DEVUELVE: RequestHandler. LANZA (via next): 401 NO_AUTORIZADO
 *   ('No autorizado', 'Token vencido o no valido' o 'La sesion fue cerrada').
 */
export const crearAutenticar =
  (auth: AuthService): RequestHandler =>
  async (req: Request, _res: Response, next: NextFunction) => {
    const [esquema, token] = (req.get('authorization') ?? '').split(' ');
    if (esquema !== 'Bearer' || !token) return next(noAutorizado());

    // [TOKEN ACCESO] firma y vencimiento
    const usuario = verificarAccessToken(token);
    if (!usuario) return next(noAutorizado('Token vencido o no valido'));
    // [TOKEN REFRESCO] aunque el JWT sea valido, la sesion pudo haberse cerrado o revocado
    if (!(await auth.sesionActiva(usuario))) return next(noAutorizado('La sesion fue cerrada'));

    req.usuario = usuario;
    next();
  };

/**
 * [ROLES Y PERMISOS] requierePermiso: middleware RBAC; el rol del usuario debe tener el permiso.
 * RECIBE: permiso (ej: 'encuestas:crear'). LANZA (via next): 401 si no hay req.usuario (falto `autenticar` antes),
 *   403 PROHIBIDO si el rol no lo tiene.
 * SI QUIERES CAMBIAR: que rol tiene que permiso -> PERMISOS_POR_ROL en domain/permisos.ts.
 */
// [ROLES Y PERMISOS] RBAC: el rol del usuario debe tener el permiso
export const requierePermiso =
  (permiso: Permiso): RequestHandler =>
  (req, _res, next) => {
    if (!req.usuario) return next(noAutorizado());
    if (!tienePermiso(req.usuario.rol, permiso)) return next(prohibido());
    next();
  };

// ---------------------------------------------------------------------
// [PROPIEDAD DEL RECURSO] ABAC: carga la encuesta de :id y revisa que el
// usuario pueda hacer <permiso> sobre ELLA (que sea suya, o que su rol vea todas)
// ---------------------------------------------------------------------
/**
 * [PROPIEDAD DEL RECURSO] crearCargarEncuestaPropia: fabrica de `encuestaPropia(permiso)`.
 * COMO FUNCIONA: 1) valida que :id sea un UUID (si no, ZodError => 400 VALIDACION)
 *   2) EncuestasService.obtenerConPermiso busca la encuesta y aplica puedeSobreEncuesta (domain/permisos.ts)
 *   3) guarda la encuesta en req.encuesta para que el controlador no la vuelva a consultar.
 * RECIBE: EncuestasService, luego el permiso. LANZA: 404 si no existe o no la puede ver, 403 si la ve pero no puede hacer <permiso>.
 */
export const crearCargarEncuestaPropia =
  (encuestas: EncuestasService) =>
  (permiso: Permiso): RequestHandler =>
  async (req, _res, next) => {
    if (!req.usuario) return next(noAutorizado());
    const id = idSchema.parse(req.params.id);
    req.encuesta = await encuestas.obtenerConPermiso(id, req.usuario, permiso);
    next();
  };
