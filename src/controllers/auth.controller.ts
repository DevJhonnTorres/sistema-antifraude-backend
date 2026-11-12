// =====================================================================
// [CONTROLADOR] [AUTENTICACION] Recibe la peticion HTTP, valida con Zod,
// llama al servicio y responde. No tiene reglas de negocio.
// =====================================================================
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import { env } from '../config/env.js';
import { loginSchema } from '../schemas/index.js';
import type { AuthService, ResultadoSesion } from '../services/auth.service.js';
import { noAutorizado } from '../utils/AppError.js';
import { hashIp } from '../utils/hash.js';

// [TOKEN REFRESCO] nombre y opciones de la cookie segura
export const COOKIE_REFRESH = 'rt';

// [SEGURIDAD] HttpOnly: JS no la puede leer (anti-XSS)
// SameSite=Strict: el navegador no la manda desde otros sitios (anti-CSRF)
// Secure: solo viaja por HTTPS. path: solo se envia a /api/auth
const opcionesCookie = (vence?: Date): CookieOptions => ({
  httpOnly: true,
  secure: env.COOKIE_SECURE,
  sameSite: 'strict',
  path: '/api/auth',
  ...(vence ? { expires: vence } : {}),
});

const leerCookie = (req: Request): string | undefined => {
  const cookies: unknown = req.cookies;
  if (typeof cookies !== 'object' || cookies === null || !(COOKIE_REFRESH in cookies)) return undefined;
  const valor = (cookies as Record<string, unknown>)[COOKIE_REFRESH];
  return typeof valor === 'string' && valor.length > 0 ? valor : undefined;
};

// [TOKEN ACCESO] el access token va en el body; el refresh SOLO en la cookie
const responderSesion = (res: Response, sesion: ResultadoSesion): void => {
  res.cookie(COOKIE_REFRESH, sesion.refreshToken, opcionesCookie(sesion.refreshVence));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ accessToken: sesion.accessToken, expiraEn: sesion.expiraEn, admin: sesion.admin });
};

export const crearAuthController = (auth: AuthService) =>
  ({
    // POST /api/auth/login
    login: async (req, res) => {
      const { email, password } = loginSchema.parse(req.body);
      responderSesion(res, await auth.login(email, password, hashIp(req.ip ?? '')));
    },

    // POST /api/auth/refresh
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

    // POST /api/auth/logout
    logout: async (req, res) => {
      await auth.cerrarSesion(leerCookie(req), hashIp(req.ip ?? ''));
      res.clearCookie(COOKIE_REFRESH, opcionesCookie());
      res.status(204).end();
    },

    // POST /api/auth/logout-todas  (requiere estar autenticado)
    logoutTodas: async (req, res) => {
      if (!req.usuario) throw noAutorizado();
      const sesiones = await auth.cerrarTodas(req.usuario, hashIp(req.ip ?? ''));
      res.clearCookie(COOKIE_REFRESH, opcionesCookie());
      res.json({ sesiones_cerradas: sesiones });
    },

    // GET /api/auth/yo
    yo: async (req, res) => {
      if (!req.usuario) throw noAutorizado();
      res.json(await auth.perfil(req.usuario.id));
    },
  }) satisfies Record<string, RequestHandler>;
