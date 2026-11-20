// =====================================================================
// [MIGRACIONES] [BASE DE DATOS] Ejecutor de migraciones versionadas
// Uso: npm run migrar
// - Lee migrations/NNN_nombre.sql en orden.
// - Las que no estan en la tabla schema_migrations se aplican, cada una
//   dentro de su propia transaccion (si falla, no queda a medias).
// - Guarda el checksum: si alguien edita una migracion ya aplicada, avisa.
// - Al final crea el superadmin inicial (ADMIN_EMAIL / ADMIN_PASSWORD) si no hay admins.
//
// QUE HACE: lleva la base de datos del estado actual al esquema que describen
// los archivos de migrations/, aplicando solo lo que falta.
// COMO FUNCIONA:
//   1) Toma un candado de PostgreSQL (pg_advisory_lock) para que dos procesos
//      no migren a la vez.
//   2) Crea (si falta) la tabla `schema_migrations` y lee que versiones ya se aplicaron.
//   3) Recorre migrations/NNN_nombre.sql en orden alfabetico (patron ^\d{3}_.+\.sql$).
//   4) Para cada una calcula sha256 del texto COMPLETO del archivo (checksum):
//      - ya aplicada y checksum igual => la salta;
//      - ya aplicada y checksum distinto => solo AVISA por consola (no la reaplica);
//      - nueva => BEGIN, ejecuta el SQL, registra version+checksum, COMMIT
//        (si falla: ROLLBACK y error).
//   5) Suelta el candado. Si se ejecuto directo, carga contenedor.js y crea el
//      superadmin inicial (`asegurarSuperadminInicial`) si no hay administradores.
// QUIEN LO USA: `npm run migrar` (package.json) y la documentacion de despliegue
//   (README.md: ejecutar contra la base de produccion antes del primer uso).
//   Exporta `migrar()` tambien para los tests de integracion (tests/integracion).
// SI QUIERES CAMBIAR ALGO:
//   - Para CAMBIAR EL ESQUEMA (agregar tabla/columna/indice, ampliar un check)
//     -> crea migrations/00N_nombre.sql con el siguiente numero (modelo:
//     migrations/002_nombre_encuesta.sql) y ejecuta `npm run migrar`. NUNCA
//     edites una migracion ya aplicada: el checksum cambia, migrar avisa
//     "cambio despues de aplicarse" y las bases ya migradas NO reciben el
//     cambio. Despues actualiza domain/tipos.ts, el repositorio que la use y
//     schemas/index.ts si el dato llega del cliente.
//   - Para cambiar el superadmin inicial -> variables ADMIN_EMAIL y
//     ADMIN_PASSWORD (min. 10 caracteres) en .env (config/env.ts); solo se
//     crea si la tabla administradores esta vacia.
//   - Para crear mas administradores -> `npm run crear-admin` (database/crearAdmin.ts).
//   - Para cambiar la carpeta de migraciones -> la constante `CARPETA`.
//   - Para permitir otro patron de nombre de archivo -> la expresion regular del `filter`.
//
// ---------------------------------------------------------------------
// [BASE DE DATOS] [MIGRACIONES] MAPA DEL ESQUEMA (documentacion de migrations/*.sql)
// Los .sql NO se comentan a proposito: el checksum sha256 guarda el archivo completo;
// editar un .sql ya aplicado dispararia el aviso en todas las bases migradas.
// Por eso el significado de cada tabla vive aqui. Ver tipos en src/domain/tipos.ts.
//
// migrations/001_esquema_inicial.sql
//   administradores   [ROLES Y PERMISOS] [SEGURIDAD] cuentas del sistema.
//       email unico y en minusculas (check email = lower(email)); rol en
//       ('superadmin','admin','auditor') (check; ampliarlo exige migracion nueva);
//       password_hash = bcrypt; activo=false bloquea el login.
//   sesiones          [TOKEN REFRESCO] refresh tokens rotativos. Solo se guarda el
//       HASH del token (token_hash unico). familia_id agrupa las rotaciones de un
//       login: reutilizar un token ya rotado revoca toda la familia. admin_id con
//       ON DELETE CASCADE; reemplazada_por enlaza al token que lo sustituyo.
//       Indice parcial sesiones_activas_por_admin (solo revocada_at IS NULL).
//   encuestas         creado_por = duenio [PROPIEDAD DEL RECURSO] (ON DELETE SET NULL);
//       redes_permitidas text[] = CIDR desde los que se puede votar (vacio = todas) [CIDR];
//       version sube en cada cambio de estado [BLOQUEO OPTIMISTA]; total_votos es un
//       contador atomico (check >= 0) [TABULACION]; checks de largo en titulo (1-200)
//       y descripcion (<= 1000) (deben coincidir con schemas/index.ts).
//   preguntas         texto (1-300) y opciones jsonb (check: debe ser un arreglo);
//       unique (encuesta_id, orden); ON DELETE CASCADE desde encuestas.
//   tokens_voto       [TOKEN DE VOTO] un token de un solo uso por intento de voto,
//       ligado a huella_hash e ip_hash; token_hash unico; usado_at != NULL => gastado;
//       puntaje_riesgo guarda el [ANTI-FRAUDE]. Indice parcial tokens_voto_vencimiento
//       (vence_at donde usado_at IS NULL) que acelera la limpieza de vencidos.
//   votos             [ANTI-FRAUDE] unique (encuesta_id, huella_hash): UNA huella = UN voto
//       por encuesta (rompe la regla "un dispositivo, un voto" si se quita);
//       token_id unico (un token, un voto); red_hash = hash del segmento /24 o /64
//       para contar rafagas; indice votos_por_red (encuesta_id, red_hash, created_at).
//   respuestas        una fila por pregunta de cada voto; unique (voto_id, pregunta_id).
//   conteo_opciones   [TABULACION] total por (pregunta_id, opcion), check total >= 0;
//       se actualiza dentro de la MISMA transaccion SERIALIZABLE del voto, nunca se recalcula.
//   auditoria         [AUDITORIA] bitacora encadenada: hash_anterior + hash (unico) =
//       sha256 del registro (ver domain/cadenaAuditoria.ts). Sin llaves foraneas a
//       proposito (el historial sobrevive al borrado de encuestas); id bigint identity
//       define el orden de la cadena; resultado en ('ok','rechazado','error');
//       indice auditoria_por_fecha (created_at DESC).
//       Trigger auditoria_sin_cambios + funcion auditoria_inmutable(): bloquea
//       UPDATE y DELETE (solo insercion). Quitarlo permitiria "maquillar" la bitacora.
//
// migrations/002_nombre_encuesta.sql
//   encuestas.nombre  [CAMPO NOMBRE] columna nueva, default '' (las encuestas
//       anteriores quedan vacias); check: '' o entre 3 y 15 caracteres
//       (misma regla que `crearEncuestaSchema.nombre` y el formulario).
//
// tabla schema_migrations (la crea este archivo, no un .sql): version (nombre del
//   archivo), checksum (sha256 del contenido), aplicada_at.
// ---------------------------------------------------------------------
// =====================================================================
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../config/db.js';
import { env } from '../config/env.js';
import { sha256 } from '../utils/hash.js';

/** [MIGRACIONES] CARPETA: ruta absoluta de migrations/ (dos niveles arriba de src/database). SI QUIERES CAMBIAR: la carpeta de los .sql. */
const CARPETA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');
/** [BLOQUEO PESIMISTA] CANDADO_MIGRACIONES: numero arbitrario de pg_advisory_lock; debe ser el mismo en todos los procesos que migran. */
// [BLOQUEO PESIMISTA] candado para que dos procesos no migren a la vez
const CANDADO_MIGRACIONES = 734_002;

/**
 * [MIGRACIONES] migrar: aplica las migraciones pendientes.
 * COMO FUNCIONA: ver el encabezado (candado, schema_migrations, checksum, una transaccion por archivo).
 * DEVUELVE: nombres de los archivos que se aplicaron en esta ejecucion (arreglo vacio si ya estaba al dia).
 * LANZA: Error '[MIGRACIONES] fallo <archivo>: ...' si una migracion falla (se hace ROLLBACK de esa migracion).
 * SI QUIERES CAMBIAR: para cambiar el esquema, crea migrations/00N_nombre.sql; no edites esta funcion.
 */
export const migrar = async (): Promise<string[]> => {
  const cliente = await pool.connect();
  const aplicadas: string[] = [];
  try {
    // [BLOQUEO PESIMISTA] si otro proceso esta migrando, este espera aqui
    await cliente.query('SELECT pg_advisory_lock($1)', [CANDADO_MIGRACIONES]);
    // [MIGRACIONES] tabla de control: que archivos ya se aplicaron y con que checksum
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
    // [MIGRACIONES] solo archivos NNN_nombre.sql, ordenados por nombre (el numero define el orden)
    const archivos = (await readdir(CARPETA)).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();

    for (const archivo of archivos) {
      const sql = await readFile(path.join(CARPETA, archivo), 'utf8');
      // [SEGURIDAD] el checksum detecta ediciones a migraciones ya aplicadas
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
    // [BLOQUEO PESIMISTA] siempre soltar el candado y devolver la conexion, aunque haya fallado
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
    // [MIGRACIONES] import dinamico: solo aqui se necesita el contenedor (servicios) para crear el superadmin
    const { servicios, colaAuditoria } = await import('../contenedor.js');
    if (await servicios.auth.asegurarSuperadminInicial(env.ADMIN_EMAIL, env.ADMIN_PASSWORD)) {
      console.log(`[MIGRACIONES] superadmin inicial creado: ${env.ADMIN_EMAIL}`);
    }
    // [COLA ASINCRONA] esperar a que la auditoria del superadmin se escriba antes de cerrar
    await colaAuditoria.drenar();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
