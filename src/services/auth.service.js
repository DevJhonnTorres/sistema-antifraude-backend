import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { consultar } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { registrar } from './auditoria.service.js';

// las sesiones de admin viven en la base (tabla sesiones_admin) para que funcionen en Vercel,
// donde cada peticion puede caer en una instancia distinta. Solo guardamos el hash del token.
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

const coinciden = (a, b) => {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
};

export const loginAdmin = async (password, ipHash) => {
  if (!env.adminPassword) throw new AppError('Falta configurar ADMIN_PASSWORD', 500);

  if (typeof password !== 'string' || !coinciden(password, env.adminPassword)) {
    await registrar({ accion: 'login_admin', actor: 'desconocido', ipHash, resultado: 'rechazado' });
    throw new AppError('Clave incorrecta', 401);
  }

  const token = randomBytes(32).toString('hex');
  await consultar('insert into sesiones_admin (token_hash, vence_at) values ($1, $2)', [
    hashToken(token),
    new Date(Date.now() + env.sesionAdminMs),
  ]);

  await registrar({ accion: 'login_admin', actor: 'admin', ipHash });
  return { token };
};

export const validarToken = async (token) => {
  if (!token) return false;

  const [sesion] = await consultar('select vence_at from sesiones_admin where token_hash = $1', [hashToken(token)]);
  if (!sesion) return false;
  return new Date(sesion.vence_at) > new Date();
};
