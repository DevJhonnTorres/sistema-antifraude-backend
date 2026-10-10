import { listarPersonajes } from '../services/personajes.service.js';

export const getPersonajes = async (req, res) => {
  res.json(await listarPersonajes({ conImagen: req.query.conImagen === 'true' }));
};
