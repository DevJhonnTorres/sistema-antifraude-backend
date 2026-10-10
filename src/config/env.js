import 'dotenv/config';

export const env = {
  port: Number(process.env.PORT) || 3000,
  corsOrigin: (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map((o) => o.trim()),
  hpApiUrl: process.env.HP_API_URL || 'https://hp-api.onrender.com/api',
  cacheTtlMs: Number(process.env.CACHE_TTL_MS) || 10 * 60 * 1000,
};
