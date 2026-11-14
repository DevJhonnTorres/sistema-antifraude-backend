// =====================================================================
// [TIPOS] Modelos del dominio (como vienen de la base de datos)
// =====================================================================

// [ROLES Y PERMISOS] roles posibles de un administrador
export type Rol = 'superadmin' | 'admin' | 'auditor';

export interface Administrador {
  id: string;
  email: string;
  nombre: string;
  password_hash: string;
  rol: Rol;
  activo: boolean;
  created_at: Date;
}

// [AUTENTICACION] lo que el middleware deja en req.usuario despues de validar el token
export interface UsuarioAutenticado {
  id: string;
  rol: Rol;
  sesionId: string;
}

// [TOKEN REFRESCO] fila de la tabla sesiones
export interface Sesion {
  id: string;
  admin_id: string;
  familia_id: string;
  token_hash: string;
  vence_at: Date;
  revocada_at: Date | null;
  motivo_revocacion: string | null;
}

export interface Pregunta {
  id: string;
  encuesta_id: string;
  texto: string;
  opciones: string[];
  orden: number;
}

export interface Encuesta {
  id: string;
  titulo: string;
  descripcion: string;
  nombre: string;
  activa: boolean;
  creado_por: string | null;
  redes_permitidas: string[];
  total_votos: number;
  version: number;
  created_at: Date;
  updated_at: Date;
}

export interface EncuestaConPreguntas extends Encuesta {
  preguntas: Pregunta[];
}

// [VALIDACION] datos ya validados por Zod para crear una encuesta
export interface NuevaEncuesta {
  titulo: string;
  descripcion: string;
  nombre: string;
  redes_permitidas: string[];
  preguntas: { texto: string; opciones: string[] }[];
}

// [TOKEN DE VOTO] fila de tokens_voto
export interface TokenVoto {
  id: string;
  encuesta_id: string;
  huella_hash: string;
  puntaje_riesgo: number;
  vence_at: Date;
  usado_at: Date | null;
}

// [AUDITORIA]
export type ResultadoAuditoria = 'ok' | 'rechazado' | 'error';
export type ActorAuditoria = 'superadmin' | 'admin' | 'auditor' | 'votante' | 'desconocido' | 'sistema';

export interface NuevoRegistroAuditoria {
  accion: string;
  entidad: string | null;
  entidadId: string | null;
  actor: ActorAuditoria;
  actorId: string | null;
  ipHash: string | null;
  resultado: ResultadoAuditoria;
  detalle: Record<string, unknown>;
  correlationId: string | null;
}

export interface RegistroAuditoria {
  id: string;
  created_at: Date;
  accion: string;
  entidad: string | null;
  entidad_id: string | null;
  actor: string;
  actor_id: string | null;
  ip_hash: string | null;
  resultado: ResultadoAuditoria;
  detalle: Record<string, unknown>;
  correlation_id: string | null;
  hash_anterior: string;
  hash: string;
}

export interface FiltroAuditoria {
  accion?: string | undefined;
  resultado?: ResultadoAuditoria | undefined;
  limite: number;
}
