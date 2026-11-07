import pg from 'pg';
import { env } from './env.js';
import { AppError } from '../utils/AppError.js';

let pool = null;

// DigitalOcean entrega la URL con ?sslmode=require; la quitamos porque pg la antepone a la opcion ssl de abajo
// con ?sslmode=disable (base local, sin SSL) se conecta sin cifrar
const prepararConexion = (url) => {
  const u = new URL(url);
  const sinSsl = u.searchParams.get('sslmode') === 'disable';
  u.searchParams.delete('sslmode');
  if (sinSsl) return { connectionString: u.toString(), ssl: false };
  // DigitalOcean pide SSL; con el certificado (DATABASE_CA_CERT) ademas se verifica el servidor
  return { connectionString: u.toString(), ssl: env.databaseCaCert ? { ca: env.databaseCaCert } : { rejectUnauthorized: false } };
};

// crea la conexion la primera vez que se usa, asi la API arranca aunque falte configurar la base
export const getDb = () => {
  if (!env.databaseUrl) throw new AppError('Falta configurar DATABASE_URL', 500);
  pool ??= new pg.Pool({
    ...prepararConexion(env.databaseUrl),
    // en Vercel cada instancia abre su propio pool: pocas conexiones para no llenar la base
    max: 3,
  });
  return pool;
};

// atajo para una consulta: devuelve las filas
export const consultar = async (sql, valores = []) => {
  const { rows } = await getDb().query(sql, valores);
  return rows;
};

// corre varias consultas en una transaccion: si una falla, no se guarda ninguna
export const enTransaccion = async (trabajo) => {
  const cliente = await getDb().connect();
  try {
    await cliente.query('begin');
    const resultado = await trabajo(cliente);
    await cliente.query('commit');
    return resultado;
  } catch (err) {
    await cliente.query('rollback');
    throw err;
  } finally {
    cliente.release();
  }
};
