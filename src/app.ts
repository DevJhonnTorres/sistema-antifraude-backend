// =====================================================================
// [CONFIGURACION] Aplicacion Express: orden de los middlewares globales
//   1. correlation-id + log por peticion
//   2. cabeceras de seguridad (helmet), CORS, cookies, JSON
//   3. rutas /api
//   4. 404 y manejador global de errores (SIEMPRE al final)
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

export const app = crearApp();
