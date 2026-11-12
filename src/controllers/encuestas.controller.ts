// =====================================================================
// [CONTROLADOR] Encuestas (publicas y de admin)
// =====================================================================
import type { Request, RequestHandler } from 'express';
import { cambiarEstadoSchema, crearEncuestaSchema, idSchema } from '../schemas/index.js';
import type { EncuestasService } from '../services/encuestas.service.js';
import { AppError, noAutorizado } from '../utils/AppError.js';
import { hashIp } from '../utils/hash.js';
import type { EncuestaConPreguntas, UsuarioAutenticado } from '../domain/tipos.js';

// [PROPIEDAD DEL RECURSO] estos dos los dejan los middlewares; si faltan es un error de configuracion de rutas
const usuarioDe = (req: Request): UsuarioAutenticado => {
  if (!req.usuario) throw noAutorizado();
  return req.usuario;
};
const encuestaDe = (req: Request): EncuestaConPreguntas => {
  if (!req.encuesta) throw new AppError('Falta el middleware cargarEncuestaPropia', 500);
  return req.encuesta;
};

export const crearEncuestasController = (encuestas: EncuestasService) =>
  ({
    // ----- [RUTAS] publicas (votante) -----
    // GET /api/encuestas
    listarPublicas: async (_req, res) => {
      res.json(await encuestas.listarPublicas());
    },
    // GET /api/encuestas/:id
    obtenerPublica: async (req, res) => {
      res.json(await encuestas.obtenerPublica(idSchema.parse(req.params.id)));
    },

    // ----- [RUTAS] admin -----
    // GET /api/admin/encuestas
    listarAdmin: async (req, res) => {
      res.json(await encuestas.listarParaAdmin(usuarioDe(req)));
    },
    // POST /api/admin/encuestas
    crear: async (req, res) => {
      const datos = crearEncuestaSchema.parse(req.body);
      res.status(201).json(await encuestas.crear(datos, usuarioDe(req), hashIp(req.ip ?? '')));
    },
    // PATCH /api/admin/encuestas/:id   [BLOQUEO OPTIMISTA] body: { activa, version }
    cambiarEstado: async (req, res) => {
      const datos = cambiarEstadoSchema.parse(req.body);
      const actualizada = await encuestas.cambiarEstado(encuestaDe(req), datos, usuarioDe(req), hashIp(req.ip ?? ''));
      res.setHeader('ETag', `"${actualizada.version}"`);
      res.json(actualizada);
    },
    // DELETE /api/admin/encuestas/:id
    eliminar: async (req, res) => {
      await encuestas.eliminar(encuestaDe(req), usuarioDe(req), hashIp(req.ip ?? ''));
      res.status(204).end();
    },
    // GET /api/admin/encuestas/:id/resultados   [TABULACION]
    resultados: async (req, res) => {
      res.json(await encuestas.resultados(encuestaDe(req)));
    },
  }) satisfies Record<string, RequestHandler>;
