import { obtenerPerfil } from '../services/perfil.service.js';

export const getPerfil = async (_req, res) => {
  res.json(await obtenerPerfil());
};
