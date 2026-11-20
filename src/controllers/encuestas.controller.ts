// =====================================================================
// [CONTROLADOR] [RUTAS] Encuestas (publicas y de admin)
//
// QUE HACE: expone por HTTP listar/ver encuestas (votante) y crear, abrir/cerrar,
//   eliminar y ver resultados (admin). No tiene reglas de negocio.
// COMO FUNCIONA:
//   1) Valida el id o el cuerpo con los schemas Zod (idSchema, crearEncuestaSchema,
//      cambiarEstadoSchema).
//   2) Obtiene el usuario (req.usuario) y, en rutas con :id de admin, la encuesta
//      (req.encuesta); ambos los dejan los middlewares autenticar y
//      cargarEncuestaPropia.
//   3) Llama a EncuestasService y responde (201 al crear, 204 al eliminar).
// QUIEN LO USA: routes/index.ts, rutas /encuestas y /admin/encuestas.
// SI QUIERES CAMBIAR ALGO:
//   - Para aceptar un campo nuevo al crear -> schemas/index.ts:crearEncuestaSchema
//     (aqui no hay que tocar nada: `crear` pasa todo `datos` al servicio), mas el
//     repositorio y el tipo NuevaEncuesta (ver receta en GUIA-DE-CAMBIOS.md).
//   - Para agregar un endpoint de encuestas -> agrega un metodo aqui, su logica
//     en EncuestasService y la ruta en routes/index.ts (receta "nuevo endpoint").
//   - Para cambiar el codigo HTTP de una respuesta -> el `res.status(...)` del metodo.
// =====================================================================
import type { Request, RequestHandler } from 'express';
import { cambiarEstadoSchema, crearEncuestaSchema, idSchema } from '../schemas/index.js';
import type { EncuestasService } from '../services/encuestas.service.js';
import { AppError, noAutorizado } from '../utils/AppError.js';
import { hashIp } from '../utils/hash.js';
import type { EncuestaConPreguntas, UsuarioAutenticado } from '../domain/tipos.js';

/**
 * [PROPIEDAD DEL RECURSO] usuarioDe / encuestaDe: leen req.usuario y req.encuesta, que dejan los middlewares.
 * COMO FUNCIONA: si faltan es un error de configuracion de rutas: usuarioDe lanza 401 NO_AUTORIZADO y encuestaDe lanza 500
 *   ("Falta el middleware cargarEncuestaPropia"), que significa que a la ruta le falta `encuestaPropia(...)` en routes/index.ts.
 * RECIBE: Request / DEVUELVE: UsuarioAutenticado / EncuestaConPreguntas.
 */
const usuarioDe = (req: Request): UsuarioAutenticado => {
  if (!req.usuario) throw noAutorizado();
  return req.usuario;
};
const encuestaDe = (req: Request): EncuestaConPreguntas => {
  if (!req.encuesta) throw new AppError('Falta el middleware cargarEncuestaPropia', 500);
  return req.encuesta;
};

/**
 * [CONTROLADOR] crearEncuestasController: fabrica los manejadores HTTP de encuestas.
 * COMO FUNCIONA: 1) recibe el EncuestasService. 2) devuelve listarPublicas, obtenerPublica, listarAdmin, crear,
 *   cambiarEstado, eliminar y resultados.
 * RECIBE: EncuestasService / DEVUELVE: objeto de RequestHandler.
 * SI QUIERES CAMBIAR: un metodo nuevo se registra en routes/index.ts con su permiso.
 */
export const crearEncuestasController = (encuestas: EncuestasService) =>
  ({
    // ----- [RUTAS] publicas (votante) -----
    /**
     * [RUTAS] listarPublicas: GET /api/encuestas (publico). DEVUELVE: EncuestaPublica[] (solo activas).
     */
    listarPublicas: async (_req, res) => {
      res.json(await encuestas.listarPublicas());
    },
    /**
     * [RUTAS] obtenerPublica: GET /api/encuestas/:id (publico). RECIBE: id uuid / DEVUELVE: EncuestaPublica.
     * LANZA: 400 VALIDACION (id mal formado), 404 NO_ENCONTRADO (no existe o esta cerrada).
     */
    obtenerPublica: async (req, res) => {
      res.json(await encuestas.obtenerPublica(idSchema.parse(req.params.id)));
    },

    // ----- [RUTAS] admin -----
    /**
     * [PROPIEDAD DEL RECURSO] listarAdmin: GET /api/admin/encuestas (permiso encuestas:leer).
     * DEVUELVE: las encuestas del admin (o todas si su rol tiene encuestas:todas).
     */
    listarAdmin: async (req, res) => {
      res.json(await encuestas.listarParaAdmin(usuarioDe(req)));
    },
    /**
     * [VALIDACION] crear: POST /api/admin/encuestas (permiso encuestas:crear).
     * COMO FUNCIONA: valida con crearEncuestaSchema, crea y responde 201 con la encuesta completa.
     * RECIBE: { titulo, nombre, descripcion?, redes_permitidas?, preguntas } / DEVUELVE: EncuestaConPreguntas. LANZA: 400 VALIDACION.
     */
    crear: async (req, res) => {
      const datos = crearEncuestaSchema.parse(req.body);
      res.status(201).json(await encuestas.crear(datos, usuarioDe(req), hashIp(req.ip ?? '')));
    },
    /**
     * [BLOQUEO OPTIMISTA] cambiarEstado: PATCH /api/admin/encuestas/:id (permiso encuestas:editar + ser duenio).
     * COMO FUNCIONA: valida { activa, version }, llama al servicio y responde la encuesta con la cabecera ETag igual a la version nueva.
     * RECIBE: { activa: boolean, version: number } / DEVUELVE: EncuestaConPreguntas. LANZA: 409 CONFLICTO_VERSION.
     */
    cambiarEstado: async (req, res) => {
      const datos = cambiarEstadoSchema.parse(req.body);
      const actualizada = await encuestas.cambiarEstado(encuestaDe(req), datos, usuarioDe(req), hashIp(req.ip ?? ''));
      res.setHeader('ETag', `"${actualizada.version}"`);
      res.json(actualizada);
    },
    /**
     * [RUTAS] eliminar: DELETE /api/admin/encuestas/:id (permiso encuestas:eliminar + ser duenio). DEVUELVE: 204 sin cuerpo.
     */
    eliminar: async (req, res) => {
      await encuestas.eliminar(encuestaDe(req), usuarioDe(req), hashIp(req.ip ?? ''));
      res.status(204).end();
    },
    /**
     * [TABULACION] resultados: GET /api/admin/encuestas/:id/resultados (permiso resultados:leer + duenio o rol con encuestas:todas).
     * DEVUELVE: ResultadosEncuesta (conteo por opcion).
     */
    resultados: async (req, res) => {
      res.json(await encuestas.resultados(encuestaDe(req)));
    },
  }) satisfies Record<string, RequestHandler>;
