import { Router } from 'express';
import { getCarta, getCartas } from '../controllers/cartas.controller.js';
import { getPerfil } from '../controllers/perfil.controller.js';
import { getPersonajes } from '../controllers/personajes.controller.js';

const router = Router();

router.get('/health', (_req, res) => res.json({ status: 'ok' }));

router.get('/cartas', getCartas);
router.get('/cartas/:id', getCarta);
router.get('/personajes', getPersonajes);
router.get('/perfil', getPerfil);

export default router;
