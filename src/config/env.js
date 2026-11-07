import 'dotenv/config';

export const env = {
  port: Number(process.env.PORT) || 3000,
  corsOrigin: (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map((o) => o.trim()),
  // cadena de conexion de PostgreSQL (DigitalOcean): solo vive en el backend, nunca en el front
  databaseUrl: process.env.DATABASE_URL,
  // certificado CA de DigitalOcean (opcional) para verificar el servidor de la base
  databaseCaCert: process.env.DATABASE_CA_CERT?.replace(/\\n/g, '\n'),
  adminPassword: process.env.ADMIN_PASSWORD,
  // sal para el hash de la IP, para no guardar la IP real
  hashSalt: process.env.HASH_SALT || 'cambiar-este-valor',
  sesionAdminMs: Number(process.env.SESION_ADMIN_MS) || 8 * 60 * 60 * 1000,
};
