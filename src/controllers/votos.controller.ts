// =====================================================================
// [CONTROLADOR] [ANTI-FRAUDE] Token de voto y voto
//
// QUE HACE: expone por HTTP los dos pasos del voto (pedir token y votar).
//   Convierte la peticion en datos limpios y delega todo a VotosService.
// COMO FUNCIONA:
//   1) clienteDe arma ClienteVotante: IP real normalizada, su hash y el
//      user-agent recortado a 300 caracteres.
//   2) solicitarToken y votar validan id y cuerpo con Zod y llaman al servicio.
//   3) Ambos responden 201; solicitarToken agrega Cache-Control: no-store.
// QUIEN LO USA: routes/index.ts (POST /encuestas/:id/token y /votar, con el
//   limite de peticiones `limiteVoto`). Llama a VotosService.
// SI QUIERES CAMBIAR ALGO:
//   - Para pedir un dato mas al votante (ej. otra senal del navegador) ->
//     solicitarTokenSchema en schemas/index.ts, SenalesCliente en
//     domain/antifraude.ts y frontend/src/services/huella.ts (lo envia) y
//     frontend/src/types/api.ts (SenalesCliente).
//   - Para cambiar de donde se saca la IP (detras de un proxy) -> NO es aqui:
//     variable TRUST_PROXY (config/env.ts) que app.ts aplica; `req.ip` ya la respeta.
//   - Para cambiar cuantas peticiones por minuto se aceptan -> variable
//     LIMITE_VOTOS_POR_MINUTO (config/env.ts), usada en routes/index.ts.
// =====================================================================
import type { Request, RequestHandler } from 'express';
import { idSchema, solicitarTokenSchema, votarSchema } from '../schemas/index.js';
import type { ClienteVotante, VotosService } from '../services/votos.service.js';
import { hashIp } from '../utils/hash.js';
import { normalizarIp } from '../utils/cidr.js';

/**
 * [HUELLA DIGITAL] clienteDe: arma los datos de red del votante (parte "red" de la huella).
 * COMO FUNCIONA: 1) normalizarIp convierte '::ffff:1.2.3.4' en '1.2.3.4'. 2) hashIp guarda la IP solo como hash. 3) user-agent recortado a 300.
 * RECIBE: Request (req.ip ya respeta TRUST_PROXY) / DEVUELVE: ClienteVotante.
 */
const clienteDe = (req: Request): ClienteVotante => {
  const ip = normalizarIp(req.ip ?? '');
  return { ip, ipHash: hashIp(ip), userAgent: (req.get('user-agent') ?? '').slice(0, 300) };
};

/**
 * [CONTROLADOR] crearVotosController: fabrica los manejadores HTTP del voto.
 * COMO FUNCIONA: 1) recibe el VotosService. 2) devuelve { solicitarToken, votar }.
 * RECIBE: VotosService / DEVUELVE: objeto de RequestHandler.
 */
export const crearVotosController = (votos: VotosService) =>
  ({
    /**
     * [TOKEN DE VOTO] solicitarToken: POST /api/encuestas/:id/token (paso 1, publico).
     * RECIBE: { huella, senales } / DEVUELVE: 201 { token, venceEn }. LANZA: 400 VALIDACION, 404, 403 RED_BLOQUEADA / RED_NO_PERMITIDA / RIESGO_ALTO, 409 YA_VOTO.
     */
    solicitarToken: async (req, res) => {
      const id = idSchema.parse(req.params.id);
      const datos = solicitarTokenSchema.parse(req.body);
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json(await votos.solicitarToken(id, datos, clienteDe(req)));
    },

    /**
     * [TABULACION] votar: POST /api/encuestas/:id/votar (paso 2, publico).
     * RECIBE: { token, huella, respuestas } / DEVUELVE: 201 { ok: true, comprobante }.
     * LANZA: 400 VALIDACION / RESPUESTAS_INVALIDAS / TOKEN_INVALIDO, 403 PROHIBIDO, 404, 409 TOKEN_USADO / ENCUESTA_CERRADA / YA_VOTO, 410 TOKEN_VENCIDO.
     */
    votar: async (req, res) => {
      const id = idSchema.parse(req.params.id);
      const datos = votarSchema.parse(req.body);
      res.status(201).json(await votos.votar(id, datos, clienteDe(req)));
    },
  }) satisfies Record<string, RequestHandler>;
