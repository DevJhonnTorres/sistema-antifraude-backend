// =====================================================================
// [LIMITE DE PETICIONES] Ventana fija por IP (en memoria)
// Frena fuerza bruta en el login y votos masivos desde una misma IP.
// LIMITACION: en Vercel cada instancia cuenta por separado (con Redis seria global).
// =====================================================================
import type { RequestHandler } from 'express';
import { AppError } from '../utils/AppError.js';

export const limitarPeticiones = ({ max = 20, ventanaMs = 60_000, nombre = 'general' } = {}): RequestHandler => {
  const conteos = new Map<string, { inicio: number; total: number }>();

  // [LIMITE DE PETICIONES] limpieza periodica para que el mapa no crezca sin fin
  setInterval(() => {
    const ahora = Date.now();
    for (const [ip, r] of conteos) if (r.inicio + ventanaMs < ahora) conteos.delete(ip);
  }, ventanaMs).unref();

  return (req, res, next) => {
    const clave = req.ip ?? 'desconocida';
    const ahora = Date.now();
    const registro = conteos.get(clave);

    if (!registro || registro.inicio + ventanaMs < ahora) {
      conteos.set(clave, { inicio: ahora, total: 1 });
      res.setHeader('RateLimit-Remaining', String(max - 1));
      return next();
    }

    registro.total += 1;
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - registro.total)));
    if (registro.total > max) {
      res.setHeader('Retry-After', String(Math.ceil((registro.inicio + ventanaMs - ahora) / 1000)));
      return next(new AppError(`Demasiadas peticiones (${nombre}), espera un momento`, 429, 'LIMITE_PETICIONES'));
    }
    next();
  };
};
