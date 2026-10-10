import { listarCartas, obtenerCarta } from '../services/cartas.service.js';

export const getCartas = async (req, res) => {
  res.json(await listarCartas(req.query));
};

export const getCarta = async (req, res) => {
  res.json(await obtenerCarta(req.params.id));
};
