// =====================================================================
// [MIGRACIONES] Ejecutor de migraciones versionadas
// Uso: npm run migrar
// - Lee migrations/NNN_nombre.sql en orden.
// - Las que no estan en la tabla schema_migrations se aplican, cada una
//   dentro de su propia transaccion (si falla, no queda a medias).
// - Guarda el checksum: si alguien edita una migracion ya aplicada, avisa.
// - Al final crea el superadmin inicial (ADMIN_EMAIL / ADMIN_PASSWORD) si no hay admins.
// =====================================================================
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../config/db.js';
import { env } from '../config/env.js';
import { sha256 } from '../utils/hash.js';

const CARPETA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');
// [BLOQUEO PESIMISTA] candado para que dos procesos no migren a la vez
const CANDADO_MIGRACIONES = 734_002;

export const migrar = async (): Promise<string[]> => {
  const cliente = await pool.connect();
  const aplicadas: string[] = [];
  try {
    await cliente.query('SELECT pg_advisory_lock($1)', [CANDADO_MIGRACIONES]);
    await cliente.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        aplicada_at timestamptz NOT NULL DEFAULT now()
      )`);

    const { rows } = await cliente.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM schema_migrations',
    );
    const yaAplicadas = new Map(rows.map((r) => [r.version, r.checksum]));
    const archivos = (await readdir(CARPETA)).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();

    for (const archivo of archivos) {
      const sql = await readFile(path.join(CARPETA, archivo), 'utf8');
      const checksum = sha256(sql);
      const previo = yaAplicadas.get(archivo);
      if (previo) {
        if (previo !== checksum)
          console.warn(
            `[MIGRACIONES] ATENCION: ${archivo} cambio despues de aplicarse. Crea una migracion nueva en vez de editarla.`,
          );
        continue;
      }
      // [TRANSACCION] cada migracion es todo o nada
      await cliente.query('BEGIN');
      try {
        await cliente.query(sql);
        await cliente.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [archivo, checksum]);
        await cliente.query('COMMIT');
        aplicadas.push(archivo);
      } catch (err) {
        await cliente.query('ROLLBACK');
        throw new Error(`[MIGRACIONES] fallo ${archivo}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    await cliente.query('SELECT pg_advisory_unlock($1)', [CANDADO_MIGRACIONES]).catch(() => undefined);
    cliente.release();
  }
  return aplicadas;
};

// [MIGRACIONES] si se ejecuta directo (npm run migrar)
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const aplicadas = await migrar();
    console.log(
      aplicadas.length ? `[MIGRACIONES] aplicadas: ${aplicadas.join(', ')}` : '[MIGRACIONES] la base ya estaba al dia',
    );
    const { servicios, colaAuditoria } = await import('../contenedor.js');
    if (await servicios.auth.asegurarSuperadminInicial(env.ADMIN_EMAIL, env.ADMIN_PASSWORD)) {
      console.log(`[MIGRACIONES] superadmin inicial creado: ${env.ADMIN_EMAIL}`);
    }
    await colaAuditoria.drenar();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
