import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { getSupabase } from '../config/supabase.js';
import { AppError } from '../utils/AppError.js';
import { registrar } from './auditoria.service.js';

// las sesiones de admin viven en Supabase (tabla sesiones_admin) para que funcionen en Vercel,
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
  const { error } = await getSupabase()
    .from('sesiones_admin')
    .insert({ token_hash: hashToken(token), vence_at: new Date(Date.now() + env.sesionAdminMs).toISOString() });
  if (error) throw new AppError(error.message, 500);

  await registrar({ accion: 'login_admin', actor: 'admin', ipHash });
  return { token };
};

export const validarToken = async (token) => {
  if (!token) return false;

  const { data, error } = await getSupabase()
    .from('sesiones_admin')
    .select('vence_at')
    .eq('token_hash', hashToken(token))
    .maybeSingle();
  if (error) throw new AppError(error.message, 500);
  if (!data) return false;
  return new Date(data.vence_at) > new Date();
};
