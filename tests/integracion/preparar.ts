// =====================================================================
// [PRUEBAS] [BASE DE DATOS] [MIGRACIONES] Preparacion de las pruebas de integracion
// Usa una base SEPARADA (antifraude_test), la vacia y la migra desde cero.
// Se puede cambiar con TEST_DATABASE_URL.
// IMPORTANTE: este archivo se importa ANTES que la app para fijar el entorno.
//
// QUE HACE: fija las variables de entorno de prueba, importa la app real y
//   ofrece utilidades (reiniciarBase, crearAdmin, nuevaHuella...) a api.test.ts.
// COMO FUNCIONA:
//   1) Calcula DATABASE_URL: TEST_DATABASE_URL, o la DATABASE_URL del .env con el
//      nombre de base cambiado a `antifraude_test`. NUNCA toca la base real.
//   2) Fija NODE_ENV=test, desactiva la cookie Secure, sube los limites de
//      peticiones y de votos por red a 1000, y bloquea la red 203.0.113.0/24
//      (CIDR_BLOQUEADOS) para probar [CIDR].
//   3) Recien despues importa config/db, migrar, la app y el contenedor, porque
//      config/env.ts lee process.env al cargarse.
//   4) hayBaseDeDatos prueba la conexion; si no hay PostgreSQL, las pruebas de
//      integracion se omiten (skip) en vez de fallar.
// QUIEN LO USA: tests/integracion/api.test.ts (lo importa primero).
// COMO CORRERLO: se ejecuta solo al correr api.test.ts (ver ese archivo).
// SI QUIERES CAMBIAR ALGO:
//   - Para probar con otra base -> exporta TEST_DATABASE_URL antes de `npm test`.
//   - Para probar una regla que dependa de una variable de entorno nueva (ver
//     GUIA-DE-CAMBIOS.md, receta de variables) -> fijala aqui ANTES de los `await import`.
//   - Para agregar un helper compartido (ej. crear una encuesta cerrada) ->
//     exportalo aqui y usalo en api.test.ts.
// =====================================================================
import 'dotenv/config';
import { randomBytes } from 'node:crypto';

// [BASE DE DATOS] la base de pruebas se deduce de la URL normal cambiando el nombre; TEST_DATABASE_URL tiene prioridad
const base = process.env.DATABASE_URL ?? 'postgresql://postgres@localhost:5432/postgres';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? base.replace(/\/[^/]+$/, '/antifraude_test');
// [CONFIGURACION] entorno de prueba: sin Secure en la cookie (supertest usa http), limites altos para no chocar con [LIMITE DE PETICIONES]
// y sin superadmin automatico (los admins de prueba se crean a mano con crearAdmin)
process.env.NODE_ENV = 'test';
process.env.COOKIE_SECURE = 'false';
process.env.LIMITE_LOGIN_POR_MINUTO = '1000';
process.env.LIMITE_VOTOS_POR_MINUTO = '1000';
process.env.MAX_VOTOS_POR_RED_HORA = '1000';
// [CIDR] red bloqueada globalmente: la prueba de CIDR la usa con X-Forwarded-For: 203.0.113.9
process.env.CIDR_BLOQUEADOS = '203.0.113.0/24';
process.env.TRUST_PROXY = 'loopback';
delete process.env.ADMIN_EMAIL;
delete process.env.ADMIN_PASSWORD;

// [CONFIGURACION] imports dinamicos DESPUES de fijar el entorno (config/env.ts lee process.env al cargarse)
const { pool } = await import('../../src/config/db.js');
const { migrar } = await import('../../src/database/migrar.js');
const { AdministradoresRepositorio } = await import('../../src/repositories/administradores.repository.js');
const { AuthService } = await import('../../src/services/auth.service.js');
const { app } = await import('../../src/app.js');
const { colaAuditoria } = await import('../../src/contenedor.js');

// [BASE DE DATOS] true si hay Postgres disponible para la prueba
// [BASE DE DATOS] true si hay Postgres disponible para la prueba (api.test.ts la usa para hacer skip)
export const hayBaseDeDatos = await pool
  .query('SELECT 1')
  .then(() => true)
  .catch(() => false);

// [MIGRACIONES] esquema limpio en cada corrida
// [MIGRACIONES] esquema limpio en cada corrida: borra todo `public` y aplica migrations/*.sql desde la 001
export const reiniciarBase = async (): Promise<void> => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrar();
};

// clave comun de todos los admins de prueba
export const CLAVE = 'clave-de-prueba-123';

// [ROLES Y PERMISOS] crea un administrador con el rol indicado directo en la base (sin pasar por la API); devuelve su id
export const crearAdmin = async (rol: 'superadmin' | 'admin' | 'auditor', email: string): Promise<string> => {
  const repo = new AdministradoresRepositorio(pool);
  const admin = await repo.crear({ email, nombre: email, rol, passwordHash: await AuthService.hashearClave(CLAVE) });
  return admin.id;
};

// [HUELLA DIGITAL] huella aleatoria (simula un dispositivo distinto)
// (una huella real es el SHA-256 en hex del navegador: 64 caracteres, igual que randomBytes(32).toString('hex'))
export const nuevaHuella = (): string => randomBytes(32).toString('hex');

// user-agent de un navegador real y senales sanas: el voto de prueba debe pasar el puntaje de riesgo
export const UA_NAVEGADOR =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
export const SENALES_OK = { canvas: true, webgl: true, webdriver: false };

// se reexportan para que api.test.ts no importe la app directamente (asi el orden de imports queda controlado)
export { app, colaAuditoria, pool };
