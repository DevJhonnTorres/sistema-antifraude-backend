// =====================================================================
// [ARQUITECTURA] Puertos (interfaces) del dominio
// Los servicios dependen de ESTAS interfaces, no de PostgreSQL directamente
// (inversion de dependencias - la "D" de SOLID). Las implementaciones reales
// estan en src/repositories y se conectan en src/contenedor.ts.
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

// [BASE DE DATOS] cualquier cosa que pueda ejecutar SQL: el pool o un cliente dentro de una transaccion
export interface Ejecutor {
  query<R extends QueryResultRow = QueryResultRow>(texto: string, params?: unknown[]): Promise<QueryResult<R>>;
}

// [TRANSACCION] niveles de aislamiento soportados
export type NivelAislamiento = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

export interface Transaccionador {
  ejecutar<T>(
    fn: (tx: Ejecutor) => Promise<T>,
    opciones?: { aislamiento?: NivelAislamiento; reintentos?: number },
  ): Promise<T>;
}

// [REPOSITORIO] administradores
export interface AdministradoresRepo {
  buscarPorEmail(email: string): Promise<Administrador | null>;
  buscarPorId(id: string): Promise<Administrador | null>;
  contar(): Promise<number>;
  crear(datos: { email: string; nombre: string; passwordHash: string; rol: Rol }): Promise<Administrador>;
}

// [REPOSITORIO] [TOKEN REFRESCO] sesiones
export interface SesionesRepo {
  crear(
    tx: Ejecutor,
    datos: { adminId: string; familiaId: string; tokenHash: string; venceAt: Date; ipHash: string | null },
  ): Promise<Sesion>;
  buscarPorHashParaActualizar(tx: Ejecutor, tokenHash: string): Promise<Sesion | null>;
  buscarPorId(id: string): Promise<Sesion | null>;
  revocar(tx: Ejecutor, id: string, motivo: string, reemplazadaPor?: string): Promise<void>;
  revocarFamilia(tx: Ejecutor, familiaId: string, motivo: string): Promise<number>;
  revocarTodasDelAdmin(tx: Ejecutor, adminId: string, motivo: string): Promise<number>;
  eliminarVencidas(): Promise<number>;
}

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
  bloquearPorHash(tx: Ejecutor, encuestaId: string, tokenHash: string): Promise<TokenVoto | null>;
  marcarUsado(tx: Ejecutor, id: string): Promise<void>;
  eliminarVencidos(): Promise<number>;
}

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

// [REPOSITORIO] [AUDITORIA]
export interface AuditoriaRepo {
  insertarEncadenado(registro: NuevoRegistroAuditoria): Promise<void>;
  listar(filtro: FiltroAuditoria): Promise<RegistroAuditoria[]>;
  recorrerEnOrden(): AsyncGenerator<RegistroAuditoria[]>;
}

export type { Pregunta };
