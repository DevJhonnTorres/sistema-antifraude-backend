import { randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';
import { registrar } from './auditoria.service.js';

// tokens de admin en memoria: token -> fecha de vencimiento (se pierden al reiniciar el servidor)
const sesiones = new Map();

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
  sesiones.set(token, Date.now() + env.sesionAdminMs);
  await registrar({ accion: 'login_admin', actor: 'admin', ipHash });
  return { token };
};

export const validarToken = (token) => {
  const vence = sesiones.get(token);
  if (!vence) return false;
  if (vence < Date.now()) {
    sesiones.delete(token);
    return false;
  }
  return true;
};
