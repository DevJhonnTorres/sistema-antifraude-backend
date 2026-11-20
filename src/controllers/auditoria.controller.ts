// =====================================================================
// [CONTROLADOR] [AUDITORIA]
//
// QUE HACE: expone por HTTP la consulta y la verificacion de la bitacora de
//   auditoria. No tiene reglas de negocio.
// COMO FUNCIONA:
//   1) listar: valida los filtros de la URL (?accion=&resultado=&limite=) con
//      filtroAuditoriaSchema y llama a AuditoriaService.listar.
//   2) verificar: llama a AuditoriaService.verificarIntegridad y responde su resultado.
//   3) Si Zod rechaza un filtro, el error sube al manejador global (400 VALIDACION).
// QUIEN LO USA: routes/index.ts (GET /admin/auditoria y /admin/auditoria/verificar),
//   despues de autenticar y requierePermiso('auditoria:leer' / 'auditoria:verificar').
// SI QUIERES CAMBIAR ALGO:
//   - Para agregar un filtro de busqueda (ej. por actor) -> schemas/index.ts:
//     filtroAuditoriaSchema, repositories/auditoria.repository.ts:listar,
//     domain/tipos.ts:FiltroAuditoria y, en el front, FiltroAuditoria en
//     frontend/src/types/api.ts y frontend/src/components/TablaAuditoria.vue.
//   - Para cambiar quien puede ver la auditoria -> domain/permisos.ts
//     (PERMISOS_POR_ROL), no este archivo.
// =====================================================================
import type { RequestHandler } from 'express';
import { filtroAuditoriaSchema } from '../schemas/index.js';
import type { AuditoriaService } from '../services/auditoria.service.js';

/**
 * [CONTROLADOR] crearAuditoriaController: fabrica los manejadores HTTP de la auditoria.
 * COMO FUNCIONA: 1) recibe el AuditoriaService. 2) devuelve un objeto con `listar` y `verificar` (RequestHandler de Express 5:
 *   los errores async se envian solos al manejador global). 3) routes/index.ts lo instancia una vez.
 * RECIBE: AuditoriaService / DEVUELVE: { listar, verificar }.
 * SI QUIERES CAMBIAR: un endpoint nuevo de auditoria -> agrega un metodo aqui y su ruta en routes/index.ts.
 */
export const crearAuditoriaController = (auditoria: AuditoriaService) =>
  ({
    /**
     * [AUDITORIA] listar: GET /api/admin/auditoria?accion=votar&resultado=rechazado&limite=50
     * RECIBE: query validada por filtroAuditoriaSchema (limite entre 1 y 500, 100 por defecto) / DEVUELVE: RegistroAuditoria[].
     * LANZA: 400 VALIDACION si el filtro es invalido; 401/403 los pone el middleware antes de llegar aqui.
     */
    listar: async (req, res) => {
      res.json(await auditoria.listar(filtroAuditoriaSchema.parse(req.query)));
    },
    /**
     * [AUDITORIA] verificar: GET /api/admin/auditoria/verificar (recalcula la cadena de hashes)
     * RECIBE: nada / DEVUELVE: { integra, registrosRevisados, primerRegistroRoto, motivo }.
     */
    verificar: async (_req, res) => {
      res.json(await auditoria.verificarIntegridad());
    },
  }) satisfies Record<string, RequestHandler>;
