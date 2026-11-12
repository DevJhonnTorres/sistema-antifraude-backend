// =====================================================================
// [ARQUITECTURA] Raiz de composicion (inyeccion de dependencias)
// Aqui y SOLO aqui se conectan las piezas concretas:
//   Repositorios (PostgreSQL) -> Servicios (reglas) -> Controladores (HTTP)
// Para pruebas se pueden pasar repositorios falsos sin tocar los servicios.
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

// [COLA ASINCRONA] concurrencia 1: la auditoria se escribe en orden (cadena de hashes)
export const colaAuditoria = new ColaEnMemoria({ concurrencia: 1, reintentos: 3 });
// [COLA ASINCRONA] tareas de mantenimiento (limpieza de tokens y sesiones vencidas)
export const colaMantenimiento = new ColaEnMemoria({ concurrencia: 1, reintentos: 1 });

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
  votos: new VotosService(repos.encuestas, repos.votos, repos.tokensVoto, transaccionador, auditoriaService, {
    minutosToken: env.TOKEN_VOTO_MINUTOS,
    umbralRiesgo: env.UMBRAL_RIESGO,
    maxVotosPorRedHora: env.MAX_VOTOS_POR_RED_HORA,
    cidrBloqueados: env.cidrBloqueados,
  }),
};

export type Servicios = typeof servicios;

// [COLA ASINCRONA] programa la limpieza; devuelve el total borrado
export const programarLimpieza = (): void => {
  colaMantenimiento.encolar('limpieza', async () => {
    await repos.tokensVoto.eliminarVencidos();
    await repos.sesiones.eliminarVencidas();
  });
};
