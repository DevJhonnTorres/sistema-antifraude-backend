import { Router } from 'express';
import { postLoginAdmin } from '../controllers/auth.controller.js';
import { getEncuesta, getEncuestas } from '../controllers/encuestas.controller.js';
import { postVoto } from '../controllers/votos.controller.js';
import { requireAdmin } from '../middlewares/auth.js';
import { limitarPeticiones } from '../middlewares/limitarPeticiones.js';
import adminRoutes from './admin.routes.js';

const router = Router();

// evita que alguien pruebe claves o vote en masa desde una misma IP
const limiteEstricto = limitarPeticiones({ max: 20 });

router.get('/health', (_req, res) => res.json({ status: 'ok' }));

router.post('/auth/admin', limiteEstricto, postLoginAdmin);

router.get('/encuestas', getEncuestas);
router.get('/encuestas/:id', getEncuesta);
router.post('/encuestas/:id/votar', limiteEstricto, postVoto);

router.use('/admin', requireAdmin, adminRoutes);

export default router;
