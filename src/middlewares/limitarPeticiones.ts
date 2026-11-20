// =====================================================================
// [LIMITE DE PETICIONES] [SEGURIDAD] Ventana fija por IP (en memoria)
// Frena fuerza bruta en el login y votos masivos desde una misma IP.
// LIMITACION: en Vercel cada instancia cuenta por separado (con Redis seria global).
//
// QUE HACE: cuenta cuantas peticiones hace cada IP en una ventana de tiempo
// y responde 429 cuando se pasa del maximo.
// COMO FUNCIONA:
//   1) `limitarPeticiones({ max, ventanaMs, nombre })` crea un Map IP -> { inicio, total }
//      propio (cada llamada = un contador independiente).
//   2) En cada peticion: sin registro o ventana vencida => abre una ventana nueva (total 1).
//   3) Si no, suma 1; si total > max => AppError 429 LIMITE_PETICIONES y
//      header Retry-After (segundos que faltan).
//   4) Siempre manda el header RateLimit-Remaining.
//   5) Un setInterval (unref) borra las IP vencidas para que el Map no crezca.
// QUIEN LO USA: src/routes/index.ts crea tres limitadores: `limiteLogin`
//   (LIMITE_LOGIN_POR_MINUTO), `limiteRefresh` (max 30 fijo) y `limiteVoto`
//   (LIMITE_VOTOS_POR_MINUTO). La IP sale de `req.ip`, que depende de
//   `trust proxy` (TRUST_PROXY en config/env.ts, aplicado en app.ts).
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar el limite del login o de votos -> variables
//     LIMITE_LOGIN_POR_MINUTO / LIMITE_VOTOS_POR_MINUTO en .env (config/env.ts); no requiere codigo.
//   - Para cambiar el limite de refresh (hoy 30 por minuto, fijo) -> el
//     `max: 30` de `limiteRefresh` en src/routes/index.ts.
//   - Para limitar otra ruta -> en src/routes/index.ts crea
//     `const limiteX = limitarPeticiones({ max: 5, ventanaMs: 60_000, nombre: 'x' })`
//     y ponlo primero en la ruta: `router.post('/x', limiteX, ...)`.
//   - Para cambiar la duracion de la ventana -> el parametro `ventanaMs` (default 60_000 = 1 minuto).
//   - Para que el conteo sea global entre instancias (Vercel) -> reemplaza el Map
//     por Redis (ver LIMITACION arriba).
//   - Para cambiar el mensaje o el codigo del 429 -> el `new AppError(...)` al final de este archivo.
// =====================================================================
import type { RequestHandler } from 'express';
import { AppError } from '../utils/AppError.js';

/**
 * [LIMITE DE PETICIONES] limitarPeticiones: fabrica de un middleware de limite por IP.
 * RECIBE: { max = 20 peticiones, ventanaMs = 60_000 ms, nombre = 'general' (sale en el mensaje de error) }.
 * DEVUELVE: RequestHandler. LANZA (via next): 429 LIMITE_PETICIONES.
 * SI QUIERES CAMBIAR: los valores por defecto -> el destructuring de parametros; los de cada ruta -> src/routes/index.ts.
 */
export const limitarPeticiones = ({ max = 20, ventanaMs = 60_000, nombre = 'general' } = {}): RequestHandler => {
  // [LIMITE DE PETICIONES] estado en memoria: IP -> inicio de ventana y total de peticiones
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

    // [LIMITE DE PETICIONES] primera peticion o ventana vencida: empieza un conteo nuevo
    if (!registro || registro.inicio + ventanaMs < ahora) {
      conteos.set(clave, { inicio: ahora, total: 1 });
      res.setHeader('RateLimit-Remaining', String(max - 1));
      return next();
    }

    registro.total += 1;
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - registro.total)));
    // [LIMITE DE PETICIONES] se paso del maximo: 429 y cuantos segundos faltan para reintentar
    if (registro.total > max) {
      res.setHeader('Retry-After', String(Math.ceil((registro.inicio + ventanaMs - ahora) / 1000)));
      return next(new AppError(`Demasiadas peticiones (${nombre}), espera un momento`, 429, 'LIMITE_PETICIONES'));
    }
    next();
  };
};
