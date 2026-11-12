import pg from 'pg';
import { env } from './env.js';

const { Pool } = pg;

export const pool = new Pool(
  env.databaseUrl
    ? { connectionString: env.databaseUrl }
    : {
        host: env.dbHost || 'localhost',
        port: env.dbPort || 5432,
        database: env.dbName || 'postgres',
        user: env.dbUser || 'postgres',
        password: env.dbPassword || '',
      }
);

export const query = (text, params) => pool.query(text, params);
