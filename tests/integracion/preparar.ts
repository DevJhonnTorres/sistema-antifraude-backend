// =====================================================================
// [PRUEBAS] Preparacion de las pruebas de integracion
// Usa una base SEPARADA (antifraude_test), la vacia y la migra desde cero.
// Se puede cambiar con TEST_DATABASE_URL.
// IMPORTANTE: este archivo se importa ANTES que la app para fijar el entorno.
// =====================================================================
import 'dotenv/config';
import { randomBytes } from 'node:crypto';

const base = process.env.DATABASE_URL ?? 'postgresql://postgres@localhost:5432/postgres';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? base.replace(/\/[^/]+$/, '/antifraude_test');
process.env.NODE_ENV = 'test';
process.env.COOKIE_SECURE = 'false';
process.env.LIMITE_LOGIN_POR_MINUTO = '1000';
process.env.LIMITE_VOTOS_POR_MINUTO = '1000';
process.env.MAX_VOTOS_POR_RED_HORA = '1000';
process.env.CIDR_BLOQUEADOS = '203.0.113.0/24';
process.env.TRUST_PROXY = 'loopback';
delete process.env.ADMIN_EMAIL;
delete process.env.ADMIN_PASSWORD;

const { pool } = await import('../../src/config/db.js');
const { migrar } = await import('../../src/database/migrar.js');
const { AdministradoresRepositorio } = await import('../../src/repositories/administradores.repository.js');
const { AuthService } = await import('../../src/services/auth.service.js');
const { app } = await import('../../src/app.js');
const { colaAuditoria } = await import('../../src/contenedor.js');

// [BASE DE DATOS] true si hay Postgres disponible para la prueba
export const hayBaseDeDatos = await pool
  .query('SELECT 1')
  .then(() => true)
  .catch(() => false);

// [MIGRACIONES] esquema limpio en cada corrida
export const reiniciarBase = async (): Promise<void> => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrar();
};

export const CLAVE = 'clave-de-prueba-123';

export const crearAdmin = async (rol: 'superadmin' | 'admin' | 'auditor', email: string): Promise<string> => {
  const repo = new AdministradoresRepositorio(pool);
  const admin = await repo.crear({ email, nombre: email, rol, passwordHash: await AuthService.hashearClave(CLAVE) });
  return admin.id;
};

// [HUELLA DIGITAL] huella aleatoria (simula un dispositivo distinto)
export const nuevaHuella = (): string => randomBytes(32).toString('hex');

export const UA_NAVEGADOR =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
export const SENALES_OK = { canvas: true, webgl: true, webdriver: false };

export { app, colaAuditoria, pool };
