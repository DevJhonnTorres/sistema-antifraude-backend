// =====================================================================
// [ARQUITECTURA] [REPOSITORIO] Puertos (interfaces) del dominio
// Los servicios dependen de ESTAS interfaces, no de PostgreSQL directamente
// (inversion de dependencias - la "D" de SOLID). Las implementaciones reales
// estan en src/repositories y se conectan en src/contenedor.ts.
//
// QUE HACE: lista los contratos (interfaces) que cada repositorio y el
// transaccionador deben cumplir, sin saber como se implementan.
// COMO FUNCIONA:
//   1) Cada servicio recibe en su constructor interfaces de este archivo.
//   2) src/contenedor.ts le pasa las clases concretas (repositories/*.ts).
//   3) En pruebas se pasan objetos falsos que cumplen la misma interfaz.
//   4) Los metodos que reciben `tx: Ejecutor` deben llamarse DENTRO de
//      `transaccionador.ejecutar(...)`; los que no, usan el pool.
// QUIEN LO USA: services/*.service.ts (dependen de los puertos),
//   repositories/*.repository.ts (los implementan), config/db.ts
//   (implementa `Transaccionador`), contenedor.ts (los conecta).
// SI QUIERES CAMBIAR ALGO:
//   - Para agregar una consulta nueva a un repositorio -> declara el metodo
//     en la interfaz de aqui (ej. `EncuestasRepo`), implementalo en
//     src/repositories/<nombre>.repository.ts y usalo desde el servicio.
//     No hace falta tocar contenedor.ts (la clase ya esta registrada).
//   - Para agregar un repositorio nuevo -> define su interfaz aqui,
//     crea la clase en src/repositories/, instanciala en `repos` de
//     src/contenedor.ts y pasala al servicio que la necesite.
//   - Para permitir otro nivel de aislamiento de transacciones -> amplia
//     `NivelAislamiento` (y revisa config/db.ts, que lo interpola en el BEGIN).
//   - Para que un metodo participe en una transaccion -> agrega el parametro
//     `tx: Ejecutor` como primer argumento (patron de SesionesRepo, VotosRepo).
// =====================================================================
import type { QueryResult, QueryResultRow } from 'pg';
import type {
  Administrador,
  EncuestaConPreguntas,
  FiltroAuditoria,
  NuevaEncuesta,
  NuevoRegistroAuditoria,
  RegistroAuditoria,
  Sesion,
  TokenVoto,
  Pregunta,
  Rol,
} from './tipos.js';

/**
 * [BASE DE DATOS] Ejecutor: cualquier cosa que sepa ejecutar SQL (el `pool` o un cliente dentro de una transaccion).
 * Por eso los repositorios aceptan `tx: Ejecutor` y funcionan igual dentro y fuera de transacciones.
 */
// [BASE DE DATOS] cualquier cosa que pueda ejecutar SQL: el pool o un cliente dentro de una transaccion
export interface Ejecutor {
  query<R extends QueryResultRow = QueryResultRow>(texto: string, params?: unknown[]): Promise<QueryResult<R>>;
}

/** [TRANSACCION] NivelAislamiento: niveles de aislamiento soportados (SERIALIZABLE es el mas estricto; se usa al votar). */
// [TRANSACCION] niveles de aislamiento soportados
export type NivelAislamiento = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

/**
 * [TRANSACCION] Transaccionador: ejecuta `fn` en una transaccion (BEGIN/COMMIT/ROLLBACK + reintentos).
 * Implementacion real: config/db.ts `transaccionador`.
 */
export interface Transaccionador {
  ejecutar<T>(
    fn: (tx: Ejecutor) => Promise<T>,
    opciones?: { aislamiento?: NivelAislamiento; reintentos?: number },
  ): Promise<T>;
}

/** [REPOSITORIO] AdministradoresRepo: acceso a la tabla `administradores`. Implementa repositories/administradores.repository.ts. */
// [REPOSITORIO] administradores
export interface AdministradoresRepo {
  buscarPorEmail(email: string): Promise<Administrador | null>;
  buscarPorId(id: string): Promise<Administrador | null>;
  contar(): Promise<number>;
  crear(datos: { email: string; nombre: string; passwordHash: string; rol: Rol }): Promise<Administrador>;
}

/**
 * [REPOSITORIO] [TOKEN REFRESCO] SesionesRepo: acceso a la tabla `sesiones` (refresh tokens rotativos).
 * Los metodos con `tx` van dentro de una transaccion (rotacion y revocacion deben ser atomicas).
 * Implementa repositories/sesiones.repository.ts.
 */
// [REPOSITORIO] [TOKEN REFRESCO] sesiones
export interface SesionesRepo {
  crear(
    tx: Ejecutor,
    datos: { adminId: string; familiaId: string; tokenHash: string; venceAt: Date; ipHash: string | null },
  ): Promise<Sesion>;
  // [BLOQUEO PESIMISTA] "ParaActualizar" = SELECT ... FOR UPDATE: bloquea la fila mientras se rota el token
  buscarPorHashParaActualizar(tx: Ejecutor, tokenHash: string): Promise<Sesion | null>;
  buscarPorId(id: string): Promise<Sesion | null>;
  revocar(tx: Ejecutor, id: string, motivo: string, reemplazadaPor?: string): Promise<void>;
  revocarFamilia(tx: Ejecutor, familiaId: string, motivo: string): Promise<number>;
  revocarTodasDelAdmin(tx: Ejecutor, adminId: string, motivo: string): Promise<number>;
  eliminarVencidas(): Promise<number>;
}

/**
 * [REPOSITORIO] EncuestasRepo: acceso a `encuestas`, `preguntas` y `conteo_opciones`.
 * cambiarEstado exige `versionEsperada` ([BLOQUEO OPTIMISTA]); sumarVotoSiActiva incrementa total_votos solo si sigue abierta.
 * Implementa repositories/encuestas.repository.ts.
 */
// [REPOSITORIO] encuestas
export interface EncuestasRepo {
  listar(filtro: { soloActivas?: boolean; creadoPor?: string }): Promise<EncuestaConPreguntas[]>;
  buscarPorId(id: string, opciones?: { soloActiva?: boolean }): Promise<EncuestaConPreguntas | null>;
  crear(tx: Ejecutor, datos: NuevaEncuesta, creadoPor: string): Promise<string>;
  cambiarEstado(id: string, activa: boolean, versionEsperada: number): Promise<boolean>;
  eliminar(id: string): Promise<boolean>;
  sumarVotoSiActiva(tx: Ejecutor, id: string): Promise<boolean>;
  conteoPorOpcion(encuestaId: string): Promise<{ pregunta_id: string; opcion: string; total: number }[]>;
}

/** [REPOSITORIO] [TOKEN DE VOTO] TokensVotoRepo: tokens de un solo uso (`tokens_voto`). Implementa repositories/tokensVoto.repository.ts. */
// [REPOSITORIO] [TOKEN DE VOTO]
export interface TokensVotoRepo {
  crear(datos: {
    encuestaId: string;
    tokenHash: string;
    huellaHash: string;
    ipHash: string;
    puntajeRiesgo: number;
    venceAt: Date;
  }): Promise<void>;
  // [BLOQUEO PESIMISTA] bloquea la fila del token para que dos votos con el mismo token no pasen a la vez
  bloquearPorHash(tx: Ejecutor, encuestaId: string, tokenHash: string): Promise<TokenVoto | null>;
  marcarUsado(tx: Ejecutor, id: string): Promise<void>;
  eliminarVencidos(): Promise<number>;
}

/** [REPOSITORIO] VotosRepo: tablas `votos`, `respuestas` y `conteo_opciones`. Implementa repositories/votos.repository.ts. */
// [REPOSITORIO] votos
export interface VotosRepo {
  existeHuella(encuestaId: string, huellaHash: string): Promise<boolean>;
  contarRecientesPorRed(encuestaId: string, redHash: string, desde: Date): Promise<number>;
  crear(
    tx: Ejecutor,
    datos: {
      encuestaId: string;
      tokenId: string;
      huellaHash: string;
      ipHash: string;
      redHash: string;
      puntajeRiesgo: number;
    },
  ): Promise<string>;
  guardarRespuestas(tx: Ejecutor, votoId: string, respuestas: { pregunta_id: string; opcion: string }[]): Promise<void>;
  sumarConteo(tx: Ejecutor, preguntaId: string, opcion: string): Promise<boolean>;
}

/**
 * [REPOSITORIO] [AUDITORIA] AuditoriaRepo: bitacora encadenada (`auditoria`).
 * insertarEncadenado calcula el hash con el ultimo registro; recorrerEnOrden entrega la cadena por lotes para verificarla.
 * Implementa repositories/auditoria.repository.ts.
 */
// [REPOSITORIO] [AUDITORIA]
export interface AuditoriaRepo {
  insertarEncadenado(registro: NuevoRegistroAuditoria): Promise<void>;
  listar(filtro: FiltroAuditoria): Promise<RegistroAuditoria[]>;
  recorrerEnOrden(): AsyncGenerator<RegistroAuditoria[]>;
}

export type { Pregunta };
