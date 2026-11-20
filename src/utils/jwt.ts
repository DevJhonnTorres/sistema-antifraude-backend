// =====================================================================
// [TOKEN ACCESO] [AUTENTICACION] Firma y verificacion del Access Token (JWT HS256)
// Vive poco (15 min por defecto). El frontend lo guarda SOLO en memoria.
//
// QUE HACE: crea y valida el JWT de corta vida que acompana cada peticion de
// un administrador (header "Authorization: Bearer <token>").
// COMO FUNCIONA:
//   1) `firmarAccessToken` firma con JWT_SECRET (HS256) un token con
//      sub = id del admin, rol, sid = id de sesion, emisor 'sistema-antifraude'
//      y expiracion ACCESS_TOKEN_MINUTOS.
//   2) `verificarAccessToken` comprueba firma, algoritmo, emisor y vencimiento,
//      y valida la forma del contenido con Zod.
//   3) El middleware ademas revisa que la sesion (sid) no este revocada.
// QUIEN LO USA: services/auth.service.ts (firmar al hacer login/refresh),
//   middlewares/autenticacion.ts (verificar en cada ruta protegida).
//   El refresh token NO es un JWT: es un token aleatorio (utils/hash.ts `tokenAleatorio`).
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar la duracion del access token -> variable ACCESS_TOKEN_MINUTOS
//     en .env (default 15 en config/env.ts); no requiere tocar este archivo.
//   - Para cambiar la duracion de la sesion/refresh -> REFRESH_TOKEN_DIAS en
//     .env (default 7; se usa en contenedor.ts / services/auth.service.ts).
//   - Para rotar el secreto de firma -> JWT_SECRET en .env (minimo 32
//     caracteres). Al cambiarlo todos los access tokens vigentes dejan de
//     servir (el usuario renueva con el refresh).
//   - Para agregar un dato al token (ej. nombre) -> agregalo al `jwt.sign(...)`
//     y a `esquemaPayload` aqui; si lo necesita el middleware, a
//     `UsuarioAutenticado` (domain/tipos.ts) y al return de `verificarAccessToken`.
//   - Para agregar un rol -> el enum de `esquemaPayload` (ademas de domain/tipos.ts
//     y domain/permisos.ts); si no, el token de ese rol se rechazaria.
// =====================================================================
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env.js';
import type { UsuarioAutenticado } from '../domain/tipos.js';

/** [TOKEN ACCESO] EMISOR: claim `iss`; el token firmado por otro emisor se rechaza. */
const EMISOR = 'sistema-antifraude';

/**
 * [VALIDACION] esquemaPayload: forma exacta que debe tener el contenido del token.
 * sub = id del admin (uuid), rol = uno de los roles, sid = id de la sesion en la tabla `sesiones`.
 * SI QUIERES CAMBIAR: al agregar un rol nuevo, incluyelo en el enum.
 */
// [VALIDACION] forma exacta que debe tener el contenido del token
const esquemaPayload = z.object({
  sub: z.uuid(),
  rol: z.enum(['superadmin', 'admin', 'auditor']),
  sid: z.uuid(),
});

/**
 * [TOKEN ACCESO] firmarAccessToken: genera el JWT de acceso.
 * COMO FUNCIONA: 1) segundos = ACCESS_TOKEN_MINUTOS * 60 2) jwt.sign con HS256, subject = usuario.id, issuer
 *   3) devuelve el token y la hora de expiracion en milisegundos (para que el frontend renueve a tiempo).
 * RECIBE: UsuarioAutenticado. DEVUELVE: { token, expiraEn }.
 */
export const firmarAccessToken = (usuario: UsuarioAutenticado): { token: string; expiraEn: number } => {
  const segundos = env.ACCESS_TOKEN_MINUTOS * 60;
  const token = jwt.sign({ rol: usuario.rol, sid: usuario.sesionId }, env.JWT_SECRET, {
    algorithm: 'HS256',
    subject: usuario.id,
    issuer: EMISOR,
    expiresIn: segundos,
  });
  return { token, expiraEn: Date.now() + segundos * 1000 };
};

/**
 * [TOKEN ACCESO] verificarAccessToken: valida un JWT y devuelve el usuario.
 * COMO FUNCIONA: 1) jwt.verify con algoritmo HS256 fijo (evita ataques "alg: none") y emisor
 *   2) valida el contenido con esquemaPayload 3) cualquier fallo => null (nunca lanza).
 * RECIBE: token (texto). DEVUELVE: UsuarioAutenticado o null (el middleware responde 401).
 */
// [TOKEN ACCESO] devuelve el usuario o null si el token es invalido, vencido o fue alterado
export const verificarAccessToken = (token: string): UsuarioAutenticado | null => {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'], issuer: EMISOR });
    const datos = esquemaPayload.safeParse(payload);
    if (!datos.success) return null;
    return { id: datos.data.sub, rol: datos.data.rol, sesionId: datos.data.sid };
  } catch {
    return null;
  }
};
