// =====================================================================
// [CONTROLADOR] [AUTENTICACION] Recibe la peticion HTTP, valida con Zod,
// llama al servicio y responde. No tiene reglas de negocio.
//
// QUE HACE: expone por HTTP el login, refresh, logout, logout-todas y perfil.
//   Es el unico lugar que toca la cookie del refresh token.
// COMO FUNCIONA:
//   1) login: valida {email, password} con loginSchema y llama a AuthService.login.
//   2) responderSesion: pone el refresh token en la cookie HttpOnly y el
//      access token en el body JSON (el refresh nunca va en el body).
//   3) refrescar/logout leen la cookie `rt` (leerCookie); si el refresh falla,
//      se borra la cookie y se relanza el error.
//   4) La IP se convierte en hash (hashIp) antes de llegar al servicio.
// QUIEN LO USA: routes/index.ts (rutas /auth/*). Usa AuthService y la
//   configuracion env.COOKIE_SECURE.
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar el nombre de la cookie -> COOKIE_REFRESH (aqui) y verifica
//     que el front no la lea (es HttpOnly, el front no la ve; solo cambia el
//     tests/integracion/api.test.ts si busca el nombre).
//   - Para cambiar el path o el SameSite de la cookie -> `opcionesCookie`.
//     OJO: el path '/api/auth' debe coincidir con las rutas de routes/index.ts;
//     SameSite 'strict' exige que el front y la API compartan sitio.
//   - Para que la cookie no exija HTTPS en local -> variable COOKIE_SECURE=false
//     (.env, ver .env.example); no se edita el codigo.
//   - Para devolver un dato nuevo en el login -> AuthService.publico/AdminPublico
//     y frontend/src/types/api.ts (RespuestaSesion).
// =====================================================================
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import { env } from '../config/env.js';
import { loginSchema } from '../schemas/index.js';
import type { AuthService, ResultadoSesion } from '../services/auth.service.js';
import { noAutorizado } from '../utils/AppError.js';
import { hashIp } from '../utils/hash.js';

/**
 * [TOKEN REFRESCO] COOKIE_REFRESH: nombre de la cookie donde viaja el refresh token.
 * SI QUIERES CAMBIAR: basta con cambiar el texto; el navegador la envia solo a /api/auth.
 */
export const COOKIE_REFRESH = 'rt';

// [SEGURIDAD] HttpOnly: JS no la puede leer (anti-XSS)
// SameSite=Strict: el navegador no la manda desde otros sitios (anti-CSRF)
// Secure: solo viaja por HTTPS. path: solo se envia a /api/auth
/**
 * [SEGURIDAD] opcionesCookie: opciones de la cookie del refresh token.
 * COMO FUNCIONA: HttpOnly + SameSite strict + Secure (segun env.COOKIE_SECURE) + path /api/auth; si recibe `vence`, la cookie expira
 *   ese dia (al borrarla se llama sin fecha).
 * RECIBE: vence? (Date) / DEVUELVE: CookieOptions. SI QUIERES CAMBIAR: la duracion real la define REFRESH_TOKEN_DIAS, no esta funcion.
 */
const opcionesCookie = (vence?: Date): CookieOptions => ({
  httpOnly: true,
  secure: env.COOKIE_SECURE,
  sameSite: 'strict',
  path: '/api/auth',
  ...(vence ? { expires: vence } : {}),
});

// [TOKEN REFRESCO] leerCookie: saca el refresh token de la cookie `rt` con comprobacion de tipos (sin `any`); undefined si falta o esta vacia
const leerCookie = (req: Request): string | undefined => {
  const cookies: unknown = req.cookies;
  if (typeof cookies !== 'object' || cookies === null || !(COOKIE_REFRESH in cookies)) return undefined;
  const valor = (cookies as Record<string, unknown>)[COOKIE_REFRESH];
  return typeof valor === 'string' && valor.length > 0 ? valor : undefined;
};

/**
 * [TOKEN ACCESO] responderSesion: responde login/refresh. El access token va en el body; el refresh SOLO en la cookie.
 * COMO FUNCIONA: 1) res.cookie con el refresh. 2) Cache-Control: no-store (que ningun cache guarde tokens). 3) JSON {accessToken, expiraEn, admin}.
 * SI QUIERES CAMBIAR: la forma del JSON debe coincidir con RespuestaSesion de frontend/src/types/api.ts.
 */
const responderSesion = (res: Response, sesion: ResultadoSesion): void => {
  res.cookie(COOKIE_REFRESH, sesion.refreshToken, opcionesCookie(sesion.refreshVence));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ accessToken: sesion.accessToken, expiraEn: sesion.expiraEn, admin: sesion.admin });
};

/**
 * [CONTROLADOR] crearAuthController: fabrica los manejadores HTTP de autenticacion.
 * COMO FUNCIONA: 1) recibe el AuthService. 2) devuelve { login, refrescar, logout, logoutTodas, yo }.
 * RECIBE: AuthService / DEVUELVE: objeto de RequestHandler (Express 5 envia los errores async al manejador global).
 * SI QUIERES CAMBIAR: un endpoint nuevo de sesion -> metodo aqui + AuthService + ruta en routes/index.ts.
 */
export const crearAuthController = (auth: AuthService) =>
  ({
    /**
     * [AUTENTICACION] login: POST /api/auth/login
     * COMO FUNCIONA: valida el cuerpo con loginSchema, llama a AuthService.login con el hash de la IP y responde la sesion.
     * RECIBE: { email, password } / DEVUELVE: { accessToken, expiraEn, admin } + cookie rt. LANZA: 400 VALIDACION, 401 NO_AUTORIZADO.
     */
    login: async (req, res) => {
      const { email, password } = loginSchema.parse(req.body);
      responderSesion(res, await auth.login(email, password, hashIp(req.ip ?? '')));
    },

    /**
     * [TOKEN REFRESCO] refrescar: POST /api/auth/refresh
     * COMO FUNCIONA: 1) lee la cookie rt (si falta => 401). 2) AuthService.refrescar rota el token. 3) si falla, borra la cookie y relanza el error.
     * RECIBE: cookie rt / DEVUELVE: igual que login. LANZA: 401 NO_AUTORIZADO.
     */
    refrescar: async (req, res) => {
      const token = leerCookie(req);
      if (!token) throw noAutorizado('No hay sesion');
      try {
        responderSesion(res, await auth.refrescar(token, hashIp(req.ip ?? '')));
      } catch (err) {
        res.clearCookie(COOKIE_REFRESH, opcionesCookie());
        throw err;
      }
    },

    /**
     * [AUTENTICACION] logout: POST /api/auth/logout
     * COMO FUNCIONA: cierra la sesion del refresh recibido y siempre borra la cookie. No exige access token.
     * RECIBE: cookie rt (opcional) / DEVUELVE: 204 sin cuerpo.
     */
    logout: async (req, res) => {
      await auth.cerrarSesion(leerCookie(req), hashIp(req.ip ?? ''));
      res.clearCookie(COOKIE_REFRESH, opcionesCookie());
      res.status(204).end();
    },

    /**
     * [TOKEN REFRESCO] logoutTodas: POST /api/auth/logout-todas (requiere estar autenticado)
     * COMO FUNCIONA: usa req.usuario (lo deja el middleware autenticar), cierra todas las sesiones y borra la cookie.
     * RECIBE: access token / DEVUELVE: { sesiones_cerradas }. LANZA: 401 NO_AUTORIZADO.
     */
    logoutTodas: async (req, res) => {
      if (!req.usuario) throw noAutorizado();
      const sesiones = await auth.cerrarTodas(req.usuario, hashIp(req.ip ?? ''));
      res.clearCookie(COOKIE_REFRESH, opcionesCookie());
      res.json({ sesiones_cerradas: sesiones });
    },

    /**
     * [AUTENTICACION] yo: GET /api/auth/yo (perfil del admin autenticado)
     * RECIBE: access token / DEVUELVE: AdminPublico { id, email, nombre, rol }. LANZA: 401 NO_AUTORIZADO, 404 si el admin ya no existe.
     */
    yo: async (req, res) => {
      if (!req.usuario) throw noAutorizado();
      res.json(await auth.perfil(req.usuario.id));
    },
  }) satisfies Record<string, RequestHandler>;
