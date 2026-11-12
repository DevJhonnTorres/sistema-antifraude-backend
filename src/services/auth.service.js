import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { query } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { registrar } from './auditoria.service.js';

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
  const venceAt = new Date(Date.now() + env.sesionAdminMs).toISOString();

  try {
    await query(
      `INSERT INTO sesiones_admin (token_hash, vence_at) VALUES ($1, $2)`,
      [hashToken(token), venceAt]
    );
  } catch (err) {
    throw new AppError(err.message, 500);
  }

  await registrar({ accion: 'login_admin', actor: 'admin', ipHash });
  return { token };
};

export const validarToken = async (token) => {
  if (!token) return false;

  try {
    const { rows } = await query(
      `SELECT vence_at FROM sesiones_admin WHERE token_hash = $1 LIMIT 1`,
      [hashToken(token)]
    );
    if (!rows.length) return false;
    return new Date(rows[0].vence_at) > new Date();
  } catch (err) {
    throw new AppError(err.message, 500);
  }
};
