// =====================================================================
// [CONFIGURACION] [RUTAS] Aplicacion Express: orden de los middlewares globales
//   1. correlation-id + log por peticion
//   2. cabeceras de seguridad (helmet), CORS, cookies, JSON
//   3. rutas /api
//   4. 404 y manejador global de errores (SIEMPRE al final)
//
// QUE HACE: construye la aplicacion Express (sin abrirla a la red) y la exporta
// como `app`. El orden de los `app.use` ES parte de la logica: Express los
// ejecuta de arriba hacia abajo.
// COMO FUNCIONA:
//   1) `trust proxy` para leer la IP real tras un proxy; se oculta x-powered-by.
//   2) `correlationId` (primero, para que TODO quede trazado).
//   3) `helmet` (cabeceras seguras), `cors` (solo los origenes de CORS_ORIGIN,
//      con credentials para la cookie del refresh token), `cookieParser`
//      y `express.json` (maximo 50kb).
//   4) `/api` => `crearRutas(servicios)` (src/routes/index.ts).
//   5) `rutaNoEncontrada` (404) y `manejadorErrores` al final.
// QUIEN LO USA: src/server.ts (`app.listen`, desarrollo/servidor propio),
//   api/index.js (Vercel, via dist/app.js) y los tests de integracion (tests/integracion).
// SI QUIERES CAMBIAR ALGO:
//   - Para agregar un middleware global (ej. compresion, logging extra) ->
//     `app.use(...)` en el lugar correcto del orden: antes de `/api` si debe
//     afectar las rutas; NUNCA despues de `manejadorErrores`.
//   - Para permitir otro origen de frontend -> variable CORS_ORIGIN en .env
//     (separados por coma; config/env.ts `corsOrigenes`); no requiere codigo.
//   - Para exponer otro header de respuesta al navegador -> `exposedHeaders` de `cors`.
//   - Para cambiar el tamano maximo del cuerpo JSON -> `express.json({ limit: '50kb' })`.
//   - Para cambiar el prefijo de la API -> `app.use('/api', ...)` aqui, mas
//     `baseURL` del cliente HTTP del frontend y la ruta en vercel.json si aplica.
//   - Para que la IP real se lea bien detras de un proxy (necesario para
//     [CIDR] y [LIMITE DE PETICIONES]) -> TRUST_PROXY en .env.
// =====================================================================
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { servicios } from './contenedor.js';
import { correlationId } from './middlewares/correlationId.js';
import { manejadorErrores, rutaNoEncontrada } from './middlewares/errores.js';
import { crearRutas } from './routes/index.js';

/**
 * [CONFIGURACION] crearApp: arma la aplicacion Express con todos sus middlewares en el orden correcto.
 * DEVUELVE: la app Express (se exporta ya creada como `app` al final del archivo).
 * SI QUIERES CAMBIAR: ver las recetas del encabezado; para pruebas con servicios falsos, llama a `crearRutas(...)` con tus propios servicios.
 */
export const crearApp = (): Express => {
  const app = express();

  // [SEGURIDAD] leer la IP real detras de proxies de confianza (necesario para [CIDR] y [LIMITE DE PETICIONES])
  app.set('trust proxy', env.trustProxy);
  app.disable('x-powered-by');

  // [CORRELATION ID] [LOGS]
  app.use(correlationId);

  // [SEGURIDAD] cabeceras HTTP seguras (CSP, no-sniff, HSTS, etc.)
  app.use(helmet());

  // [SEGURIDAD] CORS: solo los origenes configurados; credentials para la cookie del refresh token
  app.use(
    cors({
      origin: env.corsOrigenes,
      credentials: true,
      exposedHeaders: ['x-correlation-id', 'ETag', 'Retry-After'],
    }),
  );

  app.use(cookieParser());
  // [SEGURIDAD] limite de tamanio del cuerpo para evitar abusos
  app.use(express.json({ limit: '50kb' }));

  // [RUTAS]
  app.use('/api', crearRutas(servicios));

  // [ERRORES]
  app.use(rutaNoEncontrada);
  app.use(manejadorErrores);

  return app;
};

/** [CONFIGURACION] app: instancia unica ya construida que usan server.ts, api/index.js y las pruebas. */
export const app = crearApp();
