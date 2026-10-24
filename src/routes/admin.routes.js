import { Router } from 'express';
import { getAuditoria } from '../controllers/auditoria.controller.js';
import {
  deleteEncuesta,
  getEncuestasAdmin,
  getResultados,
  patchEncuesta,
  postEncuesta,
} from '../controllers/encuestas.controller.js';

// todas estas rutas pasan antes por requireAdmin (ver routes/index.js)
const router = Router();

router.get('/encuestas', getEncuestasAdmin);
router.post('/encuestas', postEncuesta);
router.patch('/encuestas/:id', patchEncuesta);
router.delete('/encuestas/:id', deleteEncuesta);
router.get('/encuestas/:id/resultados', getResultados);
router.get('/auditoria', getAuditoria);

export default router;
