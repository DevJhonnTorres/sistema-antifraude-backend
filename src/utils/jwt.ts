// =====================================================================
// [TOKEN ACCESO] Firma y verificacion del Access Token (JWT HS256)
// Vive poco (15 min por defecto). El frontend lo guarda SOLO en memoria.
// =====================================================================
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env.js';
import type { UsuarioAutenticado } from '../domain/tipos.js';

const EMISOR = 'sistema-antifraude';

// [VALIDACION] forma exacta que debe tener el contenido del token
const esquemaPayload = z.object({
  sub: z.uuid(),
  rol: z.enum(['superadmin', 'admin', 'auditor']),
  sid: z.uuid(),
});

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
