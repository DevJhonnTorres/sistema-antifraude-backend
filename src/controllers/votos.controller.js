import { votar } from '../services/votos.service.js';
import { hashIp } from '../utils/hashIp.js';

export const postVoto = async (req, res) => {
  res.status(201).json(await votar(req.params.id, req.body ?? {}, hashIp(req.ip)));
};
