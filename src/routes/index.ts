// =====================================================================
// [RUTAS] Mapa completo de endpoints de la API (/api/...)
// Cada ruta declara en orden: limite -> autenticacion -> permiso -> propiedad -> controlador
//
// QUE HACE: une cada URL + metodo HTTP con sus middlewares y su controlador.
//   Es el "indice" de la API: aqui se ve quien puede llamar a cada endpoint.
// COMO FUNCIONA:
//   1) crearRutas recibe los servicios ya construidos (contenedor.ts) y crea
//      los cuatro controladores.
//   2) Prepara los middlewares: autenticar (JWT + sesion vigente),
//      encuestaPropia (carga la encuesta y revisa que sea tuya) y tres
//      limitadores de peticiones (login, refresh, votos).
//   3) Cada router.<metodo>(ruta, ...middlewares, controlador) se ejecuta de
//      izquierda a derecha; el primer middleware que falla corta la cadena y
//      el error llega al manejador global (middlewares/errores.ts).
// QUIEN LO USA: app.ts monta este router en '/api' (app.use('/api', crearRutas(servicios))).
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar quien puede llamar una ruta -> cambia el permiso en
//     `requierePermiso('...')` y revisa domain/permisos.ts (PERMISOS_POR_ROL).
//   - Para cambiar cuantas peticiones por minuto se aceptan -> variables
//     LIMITE_LOGIN_POR_MINUTO / LIMITE_VOTOS_POR_MINUTO (config/env.ts); el
//     limite de refresh (30) esta fijo en `limiteRefresh` aqui abajo.
//   - Para agregar un endpoint -> ver [NUEVO ENDPOINT] (receta completa) mas abajo.
//   - Si cambias una ruta, cambia TAMBIEN la cadena en frontend/src/services/api.ts
//     (deben coincidir exactamente) y la tabla de endpoints de README.md.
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

/**
 * [RUTAS] crearRutas: construye el Router con todos los endpoints de la API.
 * COMO FUNCIONA: 1) instancia controladores y middlewares con los servicios recibidos. 2) registra cada ruta con
 *   su cadena: limite -> autenticar -> requierePermiso -> encuestaPropia -> controlador. 3) devuelve el router para que app.ts lo monte en /api.
 * RECIBE: Servicios (tipo de contenedor.ts) / DEVUELVE: Router de Express.
 * LANZA: nada directamente; los errores de middlewares y controladores van al manejador global.
 * SI QUIERES CAMBIAR: un endpoint nuevo -> receta [NUEVO ENDPOINT] en este archivo; nuevos servicios -> contenedor.ts (tipo Servicios).
 */
export const crearRutas = (servicios: Servicios): Router => {
  const router = Router();

  // ---------------------------------------------------------------------
  // [NUEVO ENDPOINT] RECETA para agregar un endpoint (en este orden):
  //   1) schemas/index.ts: crea el schema Zod del cuerpo/parametros (si recibe datos).
  //   2) repositories/<tabla>.repository.ts: agrega el metodo con su SQL parametrizado
  //      (si hace falta una columna o tabla nueva, primero una migrations/00N_*.sql).
  //   3) domain/puertos.ts: agrega el metodo a la interfaz (EncuestasRepo, VotosRepo...)
  //      para que el servicio dependa del puerto y no de PostgreSQL.
  //   4) services/<x>.service.ts: agrega el metodo con la regla de negocio y, si es
  //      una accion que debe quedar registrada, `this.auditoria.registrar(...)`.
  //   5) contenedor.ts: solo si creas un servicio o repositorio NUEVO (los metodos
  //      nuevos de uno existente no necesitan cambios aqui).
  //   6) controllers/<x>.controller.ts: agrega el metodo que valida con Zod, llama al servicio y responde.
  //   7) routes/index.ts (este archivo): registra router.<metodo>('/ruta', limite?, autenticar,
  //      requierePermiso('...'), encuestaPropia('...')?, controlador.metodo).
  //   8) Frontend: frontend/src/types/api.ts (tipo de la respuesta) y
  //      frontend/src/services/api.ts (funcion en apiAuth / apiVotante / apiAdmin).
  //   9) Pruebas: tests/integracion/api.test.ts (ver GUIA-DE-CAMBIOS.md).
  //   Verifica: npm run typecheck && npm test (en backend) y npm run typecheck (en frontend).
  // ---------------------------------------------------------------------

  const auth = crearAuthController(servicios.auth);
  const encuestas = crearEncuestasController(servicios.encuestas);
  const votos = crearVotosController(servicios.votos);
  const auditoria = crearAuditoriaController(servicios.auditoria);

  const autenticar = crearAutenticar(servicios.auth);
  const encuestaPropia = crearCargarEncuestaPropia(servicios.encuestas);

  // [LIMITE DE PETICIONES] limites separados por tipo de accion (ventana de 1 minuto por IP, ver middlewares/limitarPeticiones.ts)
  // login y votos se configuran con variables de entorno; refresh esta fijo en 30
  const limiteLogin = limitarPeticiones({ max: env.LIMITE_LOGIN_POR_MINUTO, nombre: 'login' });
  const limiteRefresh = limitarPeticiones({ max: 30, nombre: 'refresh' });
  const limiteVoto = limitarPeticiones({ max: env.LIMITE_VOTOS_POR_MINUTO, nombre: 'votos' });

  // GET /api/health | Publico | sin controlador (responde aqui mismo) | sirve para comprobar que la API esta viva
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // ----- [RUTAS] [AUTENTICACION] -----
  // POST /api/auth/login | Publico (con limiteLogin) | auth.controller.ts:login | inicia sesion, devuelve access token y cookie de refresh
  router.post('/auth/login', limiteLogin, auth.login);
  // POST /api/auth/refresh | Publico, requiere la cookie rt (con limiteRefresh) | auth.controller.ts:refrescar | rota el refresh token
  router.post('/auth/refresh', limiteRefresh, auth.refrescar);
  // POST /api/auth/logout | Publico (usa la cookie rt si existe) | auth.controller.ts:logout | cierra la sesion actual
  router.post('/auth/logout', auth.logout);
  // POST /api/auth/logout-todas | Cualquier admin autenticado | auth.controller.ts:logoutTodas | cierra todas sus sesiones
  router.post('/auth/logout-todas', autenticar, auth.logoutTodas);
  // GET /api/auth/yo | Cualquier admin autenticado | auth.controller.ts:yo | perfil del admin
  router.get('/auth/yo', autenticar, auth.yo);

  // ----- [RUTAS] votante (publicas) -----
  // GET /api/encuestas | Publico | encuestas.controller.ts:listarPublicas | encuestas activas
  router.get('/encuestas', encuestas.listarPublicas);
  // GET /api/encuestas/:id | Publico | encuestas.controller.ts:obtenerPublica | una encuesta activa
  router.get('/encuestas/:id', encuestas.obtenerPublica);
  // POST /api/encuestas/:id/token | Publico (con limiteVoto) | votos.controller.ts:solicitarToken | paso 1: valida red, huella y riesgo y entrega el token de un solo uso
  router.post('/encuestas/:id/token', limiteVoto, votos.solicitarToken);
  // POST /api/encuestas/:id/votar | Publico (con limiteVoto) | votos.controller.ts:votar | paso 2: registra el voto con el token
  router.post('/encuestas/:id/votar', limiteVoto, votos.votar);

  // ----- [RUTAS] [ROLES Y PERMISOS] admin -----
  // GET /api/admin/encuestas | permiso encuestas:leer (superadmin, admin, auditor) | encuestas.controller.ts:listarAdmin | las propias, o todas si el rol tiene encuestas:todas
  router.get('/admin/encuestas', autenticar, requierePermiso('encuestas:leer'), encuestas.listarAdmin);
  // POST /api/admin/encuestas | permiso encuestas:crear (superadmin, admin) | encuestas.controller.ts:crear | crea encuesta con preguntas
  router.post('/admin/encuestas', autenticar, requierePermiso('encuestas:crear'), encuestas.crear);
  // PATCH /api/admin/encuestas/:id | permiso encuestas:editar + ser duenio (encuestaPropia) | encuestas.controller.ts:cambiarEstado | abre/cierra con bloqueo optimista (version)
  router.patch(
    '/admin/encuestas/:id',
    autenticar,
    requierePermiso('encuestas:editar'),
    encuestaPropia('encuestas:editar'),
    encuestas.cambiarEstado,
  );
  // DELETE /api/admin/encuestas/:id | permiso encuestas:eliminar + ser duenio (encuestaPropia) | encuestas.controller.ts:eliminar | borra la encuesta (la auditoria se conserva)
  router.delete(
    '/admin/encuestas/:id',
    autenticar,
    requierePermiso('encuestas:eliminar'),
    encuestaPropia('encuestas:eliminar'),
    encuestas.eliminar,
  );
  // GET /api/admin/encuestas/:id/resultados | permiso resultados:leer + duenio o rol con encuestas:todas | encuestas.controller.ts:resultados | conteo por opcion
  router.get(
    '/admin/encuestas/:id/resultados',
    autenticar,
    requierePermiso('resultados:leer'),
    encuestaPropia('resultados:leer'),
    encuestas.resultados,
  );

  // ----- [RUTAS] [AUDITORIA] -----
  // GET /api/admin/auditoria | permiso auditoria:leer (superadmin, auditor) | auditoria.controller.ts:listar | bitacora con filtros ?accion=&resultado=&limite=
  router.get('/admin/auditoria', autenticar, requierePermiso('auditoria:leer'), auditoria.listar);
  // GET /api/admin/auditoria/verificar | permiso auditoria:verificar (superadmin, auditor) | auditoria.controller.ts:verificar | recalcula la cadena de hashes
  router.get('/admin/auditoria/verificar', autenticar, requierePermiso('auditoria:verificar'), auditoria.verificar);

  return router;
};
