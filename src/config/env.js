import 'dotenv/config';

export const env = {
  port: Number(process.env.PORT) || 3000,
  corsOrigin: (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map((o) => o.trim()),
  databaseUrl: process.env.DATABASE_URL || 'postgresql://postgres@localhost:5432/postgres',
  dbHost: process.env.DB_HOST || 'localhost',
  dbPort: Number(process.env.DB_PORT) || 5432,
  dbName: process.env.DB_NAME || 'postgres',
  dbUser: process.env.DB_USER || 'postgres',
  dbPassword: process.env.DB_PASSWORD || '',
  adminPassword: process.env.ADMIN_PASSWORD || 'admin1234',
  hashSalt: process.env.HASH_SALT || 'cambiar-este-valor',
  sesionAdminMs: Number(process.env.SESION_ADMIN_MS) || 8 * 60 * 60 * 1000,
};
