// =====================================================================
// [AUTENTICACION] [ROLES Y PERMISOS] [PROPIEDAD DEL RECURSO] Middlewares
// Orden en una ruta de admin:
//   autenticar -> requierePermiso('x') -> cargarEncuestaPropia('x') -> controlador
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
export const crearAutenticar =
  (auth: AuthService): RequestHandler =>
  async (req: Request, _res: Response, next: NextFunction) => {
    const [esquema, token] = (req.get('authorization') ?? '').split(' ');
    if (esquema !== 'Bearer' || !token) return next(noAutorizado());

    const usuario = verificarAccessToken(token);
    if (!usuario) return next(noAutorizado('Token vencido o no valido'));
    if (!(await auth.sesionActiva(usuario))) return next(noAutorizado('La sesion fue cerrada'));

    req.usuario = usuario;
    next();
  };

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
export const crearCargarEncuestaPropia =
  (encuestas: EncuestasService) =>
  (permiso: Permiso): RequestHandler =>
  async (req, _res, next) => {
    if (!req.usuario) return next(noAutorizado());
    const id = idSchema.parse(req.params.id);
    req.encuesta = await encuestas.obtenerConPermiso(id, req.usuario, permiso);
    next();
  };
