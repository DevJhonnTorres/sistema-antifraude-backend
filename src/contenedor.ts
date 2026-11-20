// =====================================================================
// [ARQUITECTURA] [SERVICIO] [REPOSITORIO] Raiz de composicion (inyeccion de dependencias)
// Aqui y SOLO aqui se conectan las piezas concretas:
//   Repositorios (PostgreSQL) -> Servicios (reglas) -> Controladores (HTTP)
// Para pruebas se pueden pasar repositorios falsos sin tocar los servicios.
//
// QUE HACE: crea UNA instancia de cada repositorio, cola y servicio, y le
// entrega a cada servicio lo que necesita (por constructor). Tambien expone
// `programarLimpieza` para el mantenimiento periodico.
// COMO FUNCIONA:
//   1) Se crean las colas: `colaAuditoria` (orden estricto) y `colaMantenimiento`.
//   2) `repos`: repositorios concretos con el `pool` de config/db.ts.
//   3) `auditoriaService` recibe repos.auditoria y la cola de auditoria.
//   4) `servicios` agrupa auth, encuestas, votos y auditoria, inyectando
//      repositorios, el `transaccionador`, la auditoria y valores de `env`
//      (REFRESH_TOKEN_DIAS, TOKEN_VOTO_MINUTOS, UMBRAL_RIESGO,
//      MAX_VOTOS_POR_RED_HORA, CIDR_BLOQUEADOS).
//   5) `crearRutas(servicios)` (routes/index.ts) arma los controladores con ellos.
// QUIEN LO USA: src/app.ts (`servicios`), src/server.ts (`colaAuditoria`,
//   `programarLimpieza`), src/database/migrar.ts (superadmin inicial) y los tests de integracion.
// SI QUIERES CAMBIAR ALGO:
//   - Para registrar un servicio nuevo -> crea la clase en src/services/, e
//     instanciala dentro de `servicios` pasandole los repos/colas que necesite;
//     luego recibela en `crearRutas` (src/routes/index.ts) y su controlador
//     (src/controllers/). Si necesita BD nueva: interfaz en domain/puertos.ts,
//     clase en src/repositories/, instancia en `repos`.
//   - Para cambiar el umbral de riesgo, minutos del token de voto o redes
//     bloqueadas -> NO aqui: variables UMBRAL_RIESGO, TOKEN_VOTO_MINUTOS,
//     CIDR_BLOQUEADOS en .env (config/env.ts); aqui solo se pasan a VotosService.
//   - Para cambiar los reintentos de la cola de auditoria -> `reintentos: 3` de
//     `colaAuditoria`. No subas `concurrencia` (rompe el orden de la cadena de hashes).
//   - Para agregar una tarea de mantenimiento periodica -> agrega la linea
//     dentro de `programarLimpieza` (ej. otro `eliminarVencidos`).
//   - Para probar con repositorios falsos -> construye el servicio directamente
//     en el test pasando tus objetos (cumplen las interfaces de domain/puertos.ts).
// =====================================================================
import { env } from './config/env.js';
import { pool, transaccionador } from './config/db.js';
import { AdministradoresRepositorio } from './repositories/administradores.repository.js';
import { AuditoriaRepositorio } from './repositories/auditoria.repository.js';
import { EncuestasRepositorio } from './repositories/encuestas.repository.js';
import { SesionesRepositorio } from './repositories/sesiones.repository.js';
import { TokensVotoRepositorio } from './repositories/tokensVoto.repository.js';
import { VotosRepositorio } from './repositories/votos.repository.js';
import { AuditoriaService } from './services/auditoria.service.js';
import { AuthService } from './services/auth.service.js';
import { EncuestasService } from './services/encuestas.service.js';
import { VotosService } from './services/votos.service.js';
import { ColaEnMemoria } from './utils/cola.js';

/**
 * [COLA ASINCRONA] colaAuditoria: cola de escritura de la bitacora (concurrencia 1, hasta 3 reintentos).
 * SI QUIERES CAMBIAR: los reintentos aqui; la concurrencia debe seguir en 1 (orden de la cadena de hashes).
 */
// [COLA ASINCRONA] concurrencia 1: la auditoria se escribe en orden (cadena de hashes)
export const colaAuditoria = new ColaEnMemoria({ concurrencia: 1, reintentos: 3 });
/** [COLA ASINCRONA] colaMantenimiento: cola de tareas de limpieza (1 reintento). */
// [COLA ASINCRONA] tareas de mantenimiento (limpieza de tokens y sesiones vencidas)
export const colaMantenimiento = new ColaEnMemoria({ concurrencia: 1, reintentos: 1 });

/**
 * [REPOSITORIO] repos: implementaciones concretas con PostgreSQL (cada una recibe el `pool`).
 * SI QUIERES CAMBIAR: para agregar un repositorio nuevo, instancialo aqui y pasalo al servicio que lo use.
 */
// [REPOSITORIO] implementaciones con PostgreSQL
const repos = {
  administradores: new AdministradoresRepositorio(pool),
  sesiones: new SesionesRepositorio(pool),
  encuestas: new EncuestasRepositorio(pool),
  tokensVoto: new TokensVotoRepositorio(pool),
  votos: new VotosRepositorio(pool),
  auditoria: new AuditoriaRepositorio(pool),
};

// [SERVICIO] reglas de negocio
const auditoriaService = new AuditoriaService(repos.auditoria, colaAuditoria);

/**
 * [SERVICIO] servicios: todos los servicios de negocio listos para usar (se crean UNA vez al importar este archivo).
 * Cada entrada recibe sus dependencias por constructor: el orden de los argumentos es el de cada clase en src/services/.
 * SI QUIERES CAMBIAR: para agregar un servicio, anade la propiedad aqui (ver receta en el encabezado).
 */
export const servicios = {
  auditoria: auditoriaService,
  auth: new AuthService(
    repos.administradores,
    repos.sesiones,
    transaccionador,
    auditoriaService,
    env.REFRESH_TOKEN_DIAS,
  ),
  encuestas: new EncuestasService(repos.encuestas, transaccionador, auditoriaService),
  // [ANTI-FRAUDE] parametros del motor anti-fraude, todos vienen de variables de entorno
  votos: new VotosService(repos.encuestas, repos.votos, repos.tokensVoto, transaccionador, auditoriaService, {
    minutosToken: env.TOKEN_VOTO_MINUTOS,
    umbralRiesgo: env.UMBRAL_RIESGO,
    maxVotosPorRedHora: env.MAX_VOTOS_POR_RED_HORA,
    cidrBloqueados: env.cidrBloqueados,
  }),
};

/** [TIPOS] Servicios: tipo del objeto `servicios` (lo reciben `crearRutas` y los controladores). */
export type Servicios = typeof servicios;

/**
 * [COLA ASINCRONA] programarLimpieza: encola la limpieza de tokens de voto y sesiones vencidas (no espera el resultado).
 * COMO FUNCIONA: 1) encola la tarea 'limpieza' en colaMantenimiento 2) borra tokens_voto vencidos 3) borra sesiones vencidas.
 * QUIEN LO USA: src/server.ts, al arrancar y cada 15 minutos.
 * SI QUIERES CAMBIAR: que se limpia -> las lineas de adentro; la frecuencia -> el setInterval de src/server.ts.
 */
// [COLA ASINCRONA] programa la limpieza; devuelve el total borrado
export const programarLimpieza = (): void => {
  colaMantenimiento.encolar('limpieza', async () => {
    await repos.tokensVoto.eliminarVencidos();
    await repos.sesiones.eliminarVencidas();
  });
};
