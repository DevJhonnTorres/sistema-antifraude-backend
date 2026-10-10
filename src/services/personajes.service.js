import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

// la API de Harry Potter es lenta (render.com), asi que se guarda la respuesta en memoria
let cache = { datos: null, expira: 0 };

export const limpiarCache = () => {
  cache = { datos: null, expira: 0 };
};

const traerDeApiExterna = async () => {
  let respuesta;
  try {
    respuesta = await fetch(`${env.hpApiUrl}/characters`, { signal: AbortSignal.timeout(15000) });
  } catch {
    throw new AppError('No se pudo conectar con la API de Harry Potter', 502);
  }
  if (!respuesta.ok) throw new AppError('La API de Harry Potter respondió con error', 502);
  return respuesta.json();
};

export const listarPersonajes = async ({ conImagen } = {}) => {
  if (!cache.datos || Date.now() > cache.expira) {
    cache = { datos: await traerDeApiExterna(), expira: Date.now() + env.cacheTtlMs };
  }
  return conImagen ? cache.datos.filter((p) => p.image) : cache.datos;
};
