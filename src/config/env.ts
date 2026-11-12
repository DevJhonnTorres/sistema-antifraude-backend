// =====================================================================
// [CONFIGURACION] Variables de entorno validadas con Zod
// Si falta una variable obligatoria en produccion, la API no arranca.
// =====================================================================
import 'dotenv/config';
import { z } from 'zod';

const esProduccion = process.env.NODE_ENV === 'production';

// [CONFIGURACION] en desarrollo se permiten valores por defecto; en produccion son obligatorios
const secretoDesarrollo = (nombre: string): string => `solo-desarrollo-${nombre}-cambiar-en-produccion-0000`;

const esquemaEnv = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),

  // [CONFIGURACION] origenes del frontend permitidos por CORS (separados por coma)
  CORS_ORIGIN: z.string().default('http://localhost:5173'),

  // [BASE DE DATOS] cadena de conexion de PostgreSQL
  DATABASE_URL: z.string().min(1).default('postgresql://postgres@localhost:5432/antifraude'),

  // [TOKEN ACCESO] secreto para firmar los JWT (minimo 32 caracteres)
  JWT_SECRET: esProduccion ? z.string().min(32) : z.string().min(32).default(secretoDesarrollo('jwt')),
  ACCESS_TOKEN_MINUTOS: z.coerce.number().int().positive().default(15),

  // [TOKEN REFRESCO] duracion de la sesion y si la cookie exige HTTPS
  REFRESH_TOKEN_DIAS: z.coerce.number().int().positive().default(7),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  // [SEGURIDAD] sal para guardar IPs y huellas como hash
  HASH_SALT: esProduccion ? z.string().min(16) : z.string().min(16).default(secretoDesarrollo('sal')),

  // [SEGURIDAD] proxies de confianza para leer la IP real (ej: 1 en Vercel, loopback en local)
  TRUST_PROXY: z.string().default('loopback'),

  // [TOKEN DE VOTO] minutos de vida del token de un solo uso
  TOKEN_VOTO_MINUTOS: z.coerce.number().int().positive().default(10),

  // [ANTI-FRAUDE] umbral de riesgo para rechazar y maximo de votos por segmento de red por hora
  UMBRAL_RIESGO: z.coerce.number().int().min(1).max(100).default(60),
  MAX_VOTOS_POR_RED_HORA: z.coerce.number().int().positive().default(30),

  // [CIDR] redes bloqueadas globalmente (ej: "10.0.0.0/8,203.0.113.0/24")
  CIDR_BLOQUEADOS: z.string().default(''),

  // [MIGRACIONES] superadmin inicial que se crea si la tabla de administradores esta vacia
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD: z.string().min(10).optional(),

  // [LIMITE DE PETICIONES] maximo de peticiones por IP por minuto
  LIMITE_LOGIN_POR_MINUTO: z.coerce.number().int().positive().default(10),
  LIMITE_VOTOS_POR_MINUTO: z.coerce.number().int().positive().default(20),

  // [LOGS] nivel minimo de logs
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

const resultado = esquemaEnv.safeParse(process.env);

if (!resultado.success) {
  // [ERRORES] se usa console aqui porque el logger depende de esta configuracion
  console.error('[CONFIGURACION] Variables de entorno no validas:', z.treeifyError(resultado.error));
  throw new Error('Configuracion de entorno no valida');
}

const datos = resultado.data;

const lista = (valor: string): string[] =>
  valor
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

export const env = {
  ...datos,
  esProduccion: datos.NODE_ENV === 'production',
  esPrueba: datos.NODE_ENV === 'test',
  corsOrigenes: lista(datos.CORS_ORIGIN),
  cidrBloqueados: lista(datos.CIDR_BLOQUEADOS),
  // [SEGURIDAD] "1", "2"... se interpretan como numero de saltos de proxy
  trustProxy: /^\d+$/.test(datos.TRUST_PROXY) ? Number(datos.TRUST_PROXY) : datos.TRUST_PROXY,
} as const;

export type Env = typeof env;
