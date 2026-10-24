import { validarToken } from '../services/auth.service.js';
import { AppError } from '../utils/AppError.js';

// deja pasar solo a quien mande un token de admin valido (Authorization: Bearer <token>)
export const requireAdmin = async (req, _res, next) => {
  try {
    const [esquema, token] = (req.get('authorization') ?? '').split(' ');
    if (esquema !== 'Bearer' || !(await validarToken(token))) return next(new AppError('No autorizado', 401));
    next();
  } catch (err) {
    next(err);
  }
};
