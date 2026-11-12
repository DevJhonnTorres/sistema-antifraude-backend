// =====================================================================
// [RUTAS] Mapa completo de endpoints de la API (/api/...)
// Cada ruta declara en orden: limite -> autenticacion -> permiso -> propiedad -> controlador
// =====================================================================
import { Router } from 'express';
import { env } from '../config/env.js';
import type { Servicios } from '../contenedor.js';
import { crearAuditoriaController } from '../controllers/auditoria.controller.js';
import { crearAuthController } from '../controllers/auth.controller.js';
import { crearEncuestasController } from '../controllers/encuestas.controller.js';
import { crearVotosController } from '../controllers/votos.controller.js';
import { crearAutenticar, crearCargarEncuestaPropia, requierePermiso } from '../middlewares/autenticacion.js';
import { limitarPeticiones } from '../middlewares/limitarPeticiones.js';

export const crearRutas = (servicios: Servicios): Router => {
  const router = Router();

  const auth = crearAuthController(servicios.auth);
  const encuestas = crearEncuestasController(servicios.encuestas);
  const votos = crearVotosController(servicios.votos);
  const auditoria = crearAuditoriaController(servicios.auditoria);

  const autenticar = crearAutenticar(servicios.auth);
  const encuestaPropia = crearCargarEncuestaPropia(servicios.encuestas);

  // [LIMITE DE PETICIONES] limites separados por tipo de accion
  const limiteLogin = limitarPeticiones({ max: env.LIMITE_LOGIN_POR_MINUTO, nombre: 'login' });
  const limiteRefresh = limitarPeticiones({ max: 30, nombre: 'refresh' });
  const limiteVoto = limitarPeticiones({ max: env.LIMITE_VOTOS_POR_MINUTO, nombre: 'votos' });

  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // ----- [RUTAS] [AUTENTICACION] -----
  router.post('/auth/login', limiteLogin, auth.login);
  router.post('/auth/refresh', limiteRefresh, auth.refrescar);
  router.post('/auth/logout', auth.logout);
  router.post('/auth/logout-todas', autenticar, auth.logoutTodas);
  router.get('/auth/yo', autenticar, auth.yo);

  // ----- [RUTAS] votante (publicas) -----
  router.get('/encuestas', encuestas.listarPublicas);
  router.get('/encuestas/:id', encuestas.obtenerPublica);
  router.post('/encuestas/:id/token', limiteVoto, votos.solicitarToken);
  router.post('/encuestas/:id/votar', limiteVoto, votos.votar);

  // ----- [RUTAS] [ROLES Y PERMISOS] admin -----
  router.get('/admin/encuestas', autenticar, requierePermiso('encuestas:leer'), encuestas.listarAdmin);
  router.post('/admin/encuestas', autenticar, requierePermiso('encuestas:crear'), encuestas.crear);
  router.patch(
    '/admin/encuestas/:id',
    autenticar,
    requierePermiso('encuestas:editar'),
    encuestaPropia('encuestas:editar'),
    encuestas.cambiarEstado,
  );
  router.delete(
    '/admin/encuestas/:id',
    autenticar,
    requierePermiso('encuestas:eliminar'),
    encuestaPropia('encuestas:eliminar'),
    encuestas.eliminar,
  );
  router.get(
    '/admin/encuestas/:id/resultados',
    autenticar,
    requierePermiso('resultados:leer'),
    encuestaPropia('resultados:leer'),
    encuestas.resultados,
  );

  // ----- [RUTAS] [AUDITORIA] -----
  router.get('/admin/auditoria', autenticar, requierePermiso('auditoria:leer'), auditoria.listar);
  router.get('/admin/auditoria/verificar', autenticar, requierePermiso('auditoria:verificar'), auditoria.verificar);

  return router;
};
