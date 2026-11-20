// =====================================================================
// [ROLES Y PERMISOS] [MIGRACIONES] Script para crear administradores desde la terminal
// Uso: npm run crear-admin -- <email> <clave> <rol> "<nombre>"
//   rol: superadmin | admin | auditor
// La clave se guarda con bcrypt (nunca en texto plano).
//
// QUE HACE: crea un administrador (con rol) en la base de datos sin pasar por
// la API. Es la forma de crear admins y auditores adicionales.
// COMO FUNCIONA:
//   1) Valida los argumentos de la linea de comandos con Zod (email valido,
//      clave de minimo 10 caracteres, rol permitido, nombre opcional).
//   2) Si no cumplen, imprime el uso y sale con codigo 1.
//   3) Hashea la clave con bcrypt (`AuthService.hashearClave`) y la guarda con
//      `AdministradoresRepositorio.crear` (el email se guarda en minusculas).
//   4) Cierra el pool para que el proceso termine.
// QUIEN LO USA: se ejecuta a mano con `npm run crear-admin -- ...` (package.json).
//   El superadmin inicial NO se crea aqui sino en database/migrar.ts
//   (ADMIN_EMAIL / ADMIN_PASSWORD).
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar el largo minimo de la clave -> `z.string().min(10, ...)` aqui
//     y `ADMIN_PASSWORD` (`.min(10)`) en src/config/env.ts para que sean coherentes.
//   - Para agregar un rol nuevo -> el `z.enum([...])` de aqui, `Rol` en
//     domain/tipos.ts, PERMISOS_POR_ROL en domain/permisos.ts, el enum de
//     `esquemaPayload` en utils/jwt.ts y una migracion nueva que amplie el
//     check de la columna `administradores.rol` (ver src/database/migrar.ts).
//   - Para cambiar el nombre por defecto -> `.default('Administrador')`.
//   - Para que bcrypt use otro costo de hash -> `hashearClave` en services/auth.service.ts.
// =====================================================================
import { z } from 'zod';
import { pool } from '../config/db.js';
import { AdministradoresRepositorio } from '../repositories/administradores.repository.js';
import { AuthService } from '../services/auth.service.js';

// [VALIDACION] argumentos de la terminal: email, clave, rol y nombre (process.argv.slice(2) quita "node" y el script)
const argumentos = z
  .tuple([
    z.email('Email no valido'),
    z.string().min(10, 'La clave debe tener al menos 10 caracteres'),
    z.enum(['superadmin', 'admin', 'auditor']),
    z.string().min(1).default('Administrador'),
  ])
  .safeParse(process.argv.slice(2));

if (!argumentos.success) {
  console.error('Uso: npm run crear-admin -- <email> <clave> <superadmin|admin|auditor> "<nombre>"');
  console.error(argumentos.error.issues.map((i) => `- ${i.message}`).join('\n'));
  process.exit(1);
}

const [email, clave, rol, nombre] = argumentos.data;
try {
  const repo = new AdministradoresRepositorio(pool);
  // [SEGURIDAD] la clave se hashea con bcrypt antes de guardarse
  const admin = await repo.crear({ email, nombre, rol, passwordHash: await AuthService.hashearClave(clave) });
  console.log(`[ROLES Y PERMISOS] creado ${admin.email} con rol ${admin.rol}`);
} catch (err) {
  console.error('No se pudo crear:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
