import {
  cambiarEstadoEncuesta,
  crearEncuesta,
  eliminarEncuesta,
  listarEncuestas,
  obtenerEncuesta,
} from '../services/encuestas.service.js';
import { obtenerResultados } from '../services/votos.service.js';
import { hashIp } from '../utils/hashIp.js';

// publico: solo encuestas activas
export const getEncuestas = async (_req, res) => {
  res.json(await listarEncuestas({ soloActivas: true }));
};

export const getEncuesta = async (req, res) => {
  res.json(await obtenerEncuesta(req.params.id, { soloActiva: true }));
};

// admin: todas las encuestas y sus resultados
export const getEncuestasAdmin = async (_req, res) => {
  res.json(await listarEncuestas());
};

export const postEncuesta = async (req, res) => {
  res.status(201).json(await crearEncuesta(req.body ?? {}, hashIp(req.ip)));
};

export const patchEncuesta = async (req, res) => {
  res.json(await cambiarEstadoEncuesta(req.params.id, req.body?.activa, hashIp(req.ip)));
};

export const deleteEncuesta = async (req, res) => {
  await eliminarEncuesta(req.params.id, hashIp(req.ip));
  res.status(204).end();
};

export const getResultados = async (req, res) => {
  res.json(await obtenerResultados(req.params.id));
};
