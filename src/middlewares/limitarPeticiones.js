import { AppError } from '../utils/AppError.js';

// cuenta las peticiones por IP en una ventana de tiempo para frenar intentos masivos
export const limitarPeticiones = ({ max = 20, ventanaMs = 60 * 1000 } = {}) => {
  const conteos = new Map();

  return (req, _res, next) => {
    const ahora = Date.now();
    const registro = conteos.get(req.ip);

    if (!registro || registro.inicio + ventanaMs < ahora) {
      conteos.set(req.ip, { inicio: ahora, total: 1 });
      return next();
    }

    registro.total += 1;
    if (registro.total > max) return next(new AppError('Demasiadas peticiones, espera un minuto', 429));
    next();
  };
};
