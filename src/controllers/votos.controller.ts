// =====================================================================
// [CONTROLADOR] [ANTI-FRAUDE] Token de voto y voto
// =====================================================================
import type { Request, RequestHandler } from 'express';
import { idSchema, solicitarTokenSchema, votarSchema } from '../schemas/index.js';
import type { ClienteVotante, VotosService } from '../services/votos.service.js';
import { hashIp } from '../utils/hash.js';
import { normalizarIp } from '../utils/cidr.js';

// [HUELLA DIGITAL] parte "red" de la huella: IP real (segun trust proxy) y user-agent
const clienteDe = (req: Request): ClienteVotante => {
  const ip = normalizarIp(req.ip ?? '');
  return { ip, ipHash: hashIp(ip), userAgent: (req.get('user-agent') ?? '').slice(0, 300) };
};

export const crearVotosController = (votos: VotosService) =>
  ({
    // POST /api/encuestas/:id/token   [TOKEN DE VOTO] paso 1
    solicitarToken: async (req, res) => {
      const id = idSchema.parse(req.params.id);
      const datos = solicitarTokenSchema.parse(req.body);
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json(await votos.solicitarToken(id, datos, clienteDe(req)));
    },

    // POST /api/encuestas/:id/votar   [TABULACION] paso 2
    votar: async (req, res) => {
      const id = idSchema.parse(req.params.id);
      const datos = votarSchema.parse(req.body);
      res.status(201).json(await votos.votar(id, datos, clienteDe(req)));
    },
  }) satisfies Record<string, RequestHandler>;
