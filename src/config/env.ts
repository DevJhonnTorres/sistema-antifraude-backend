// =====================================================================
// [CONFIGURACION] Variables de entorno validadas con Zod
// Si falta una variable obligatoria en produccion, la API no arranca.
//
// QUE HACE: lee process.env (y el archivo .env), valida tipos y rangos con Zod
// y exporta el objeto `env` ya tipado. Es la UNICA puerta de entrada a la
// configuracion: el resto del codigo nunca lee process.env directamente
// (excepcion: utils/logger.ts, para evitar un import circular).
// COMO FUNCIONA:
//   1) `import 'dotenv/config'` carga .env en process.env.
//   2) `esquemaEnv` define cada variable, su tipo y su valor por defecto.
//      En desarrollo JWT_SECRET y HASH_SALT tienen valor por defecto; en
//      produccion (NODE_ENV=production) son obligatorios.
//   3) Si la validacion falla se imprime el detalle y se lanza un Error
//      (la API no arranca).
//   4) `env` agrega campos derivados: esProduccion, esPrueba, corsOrigenes,
//      cidrBloqueados (listas separadas por coma) y trustProxy (numero o texto).
// QUIEN LO USA: casi todo el backend: app.ts, contenedor.ts, config/db.ts,
//   routes/index.ts, controllers/auth.controller.ts, utils/jwt.ts, utils/hash.ts,
//   database/migrar.ts. Los valores de ejemplo viven en .env.example.
// SI QUIERES CAMBIAR ALGO:
//   - Para agregar una variable de entorno nueva -> agrega la clave a
//     `esquemaEnv` (con su `.default(...)` si es opcional), documentala en
//     .env.example y, si es de despliegue, en la lista de variables de
//     Vercel / README.md. Si necesitas una lista, usa el helper `lista(...)`
//     y exponla dentro de `env` como hacen `corsOrigenes` y `cidrBloqueados`.
//   - Para cambiar la duracion del access token -> variable ACCESS_TOKEN_MINUTOS
//     (default 15 aqui; se usa en utils/jwt.ts `firmarAccessToken`).
//   - Para cambiar la duracion de la sesion (refresh token) -> REFRESH_TOKEN_DIAS
//     (default 7; se usa en contenedor.ts al crear AuthService).
//   - Para cambiar el umbral de riesgo o el maximo de votos por red ->
//     UMBRAL_RIESGO (1-100, default 60) y MAX_VOTOS_POR_RED_HORA (default 30);
//     llegan a VotosService desde contenedor.ts.
//   - Para bloquear una IP/CIDR globalmente -> CIDR_BLOQUEADOS en .env
//     (separados por coma, ej: "10.0.0.0/8,203.0.113.0/24"); no requiere codigo.
//   - Para cambiar el limite de peticiones -> LIMITE_LOGIN_POR_MINUTO y
//     LIMITE_VOTOS_POR_MINUTO (el de refresh esta fijo en routes/index.ts).
// =====================================================================
import 'dotenv/config';
import { z } from 'zod';

const esProduccion = process.env.NODE_ENV === 'production';

/**
 * [CONFIGURACION] secretoDesarrollo: valor por defecto SOLO para desarrollo/pruebas
 * (JWT_SECRET y HASH_SALT). En produccion el esquema exige variables reales.
 * RECIBE: nombre del secreto. DEVUELVE: texto de relleno de mas de 32 caracteres.
 */
// [CONFIGURACION] en desarrollo se permiten valores por defecto; en produccion son obligatorios
const secretoDesarrollo = (nombre: string): string => `solo-desarrollo-${nombre}-cambiar-en-produccion-0000`;

/**
 * [CONFIGURACION] esquemaEnv: contrato de TODAS las variables de entorno.
 * COMO FUNCIONA: z.coerce.number() convierte el texto del .env a numero; .default() da el valor si falta.
 * SI QUIERES CAMBIAR: un valor por defecto -> edita su `.default(...)` aqui Y su linea en .env.example.
 */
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

// [VALIDACION] safeParse no lanza: devuelve success=false con el detalle de cada variable mala
const resultado = esquemaEnv.safeParse(process.env);

if (!resultado.success) {
  // [ERRORES] se usa console aqui porque el logger depende de esta configuracion
  console.error('[CONFIGURACION] Variables de entorno no validas:', z.treeifyError(resultado.error));
  throw new Error('Configuracion de entorno no valida');
}

const datos = resultado.data;

/**
 * [CONFIGURACION] lista: convierte "a, b,,c" en ['a','b','c'] (separa por coma, recorta y quita vacios).
 * QUIEN LO USA: corsOrigenes y cidrBloqueados mas abajo.
 */
const lista = (valor: string): string[] =>
  valor
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

/**
 * [CONFIGURACION] env: configuracion final de solo lectura que importa el resto del backend.
 * Incluye los valores validados + derivados (esProduccion, esPrueba, corsOrigenes, cidrBloqueados, trustProxy).
 * SI QUIERES CAMBIAR: para exponer un valor derivado nuevo agregalo en este objeto.
 */
export const env = {
  ...datos,
  esProduccion: datos.NODE_ENV === 'production',
  esPrueba: datos.NODE_ENV === 'test',
  corsOrigenes: lista(datos.CORS_ORIGIN),
  cidrBloqueados: lista(datos.CIDR_BLOQUEADOS),
  // [SEGURIDAD] "1", "2"... se interpretan como numero de saltos de proxy
  trustProxy: /^\d+$/.test(datos.TRUST_PROXY) ? Number(datos.TRUST_PROXY) : datos.TRUST_PROXY,
} as const;

/** [TIPOS] Env: tipo del objeto `env` (para pasarlo como parametro tipado). */
export type Env = typeof env;
