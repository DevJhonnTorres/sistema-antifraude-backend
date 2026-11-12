// =====================================================================
// [ROLES Y PERMISOS] Script para crear administradores desde la terminal
// Uso: npm run crear-admin -- <email> <clave> <rol> "<nombre>"
//   rol: superadmin | admin | auditor
// La clave se guarda con bcrypt (nunca en texto plano).
// =====================================================================
import { z } from 'zod';
import { pool } from '../config/db.js';
import { AdministradoresRepositorio } from '../repositories/administradores.repository.js';
import { AuthService } from '../services/auth.service.js';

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
  const admin = await repo.crear({ email, nombre, rol, passwordHash: await AuthService.hashearClave(clave) });
  console.log(`[ROLES Y PERMISOS] creado ${admin.email} con rol ${admin.rol}`);
} catch (err) {
  console.error('No se pudo crear:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
