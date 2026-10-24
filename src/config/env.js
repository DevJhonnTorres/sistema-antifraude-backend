import 'dotenv/config';

export const env = {
  port: Number(process.env.PORT) || 3000,
  corsOrigin: (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map((o) => o.trim()),
  supabaseUrl: process.env.SUPABASE_URL,
  // service key: solo vive en el backend, nunca en el front
  supabaseKey: process.env.SUPABASE_SERVICE_KEY,
  adminPassword: process.env.ADMIN_PASSWORD,
  // sal para el hash de la IP, para no guardar la IP real
  hashSalt: process.env.HASH_SALT || 'cambiar-este-valor',
  sesionAdminMs: Number(process.env.SESION_ADMIN_MS) || 8 * 60 * 60 * 1000,
};
