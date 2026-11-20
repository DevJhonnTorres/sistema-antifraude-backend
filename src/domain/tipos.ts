// =====================================================================
// [TIPOS] [BASE DE DATOS] Modelos del dominio (como vienen de la base de datos)
//
// QUE HACE: define las interfaces TypeScript que representan las filas de las
// tablas y los datos que viajan entre capas. Los nombres de campo en
// snake_case (password_hash, created_at) son IGUALES a las columnas SQL.
// COMO FUNCIONA:
//   1) Cada interfaz refleja una tabla de migrations/001_*.sql (+ 002).
//   2) Los repositorios devuelven estos tipos al leer con pg.
//   3) Los servicios y controladores los usan para tipar su logica.
//   4) Los tipos "Nuevo..." son datos ya validados por Zod listos para guardar.
// QUIEN LO USA: casi todo el backend: domain/*.ts, repositories/*.ts,
//   services/*.ts, controllers/*.ts, middlewares/autenticacion.ts y
//   types/express.d.ts. Las tablas estan documentadas en src/database/migrar.ts.
// SI QUIERES CAMBIAR ALGO:
//   - Para agregar una columna a una tabla -> crea migrations/00N_nombre.sql
//     (nunca edites una migracion ya aplicada; ver src/database/migrar.ts),
//     agrega el campo a la interfaz de aqui, al SELECT/INSERT del repositorio
//     correspondiente (src/repositories/*.repository.ts) y, si el usuario la
//     envia, al esquema de src/schemas/index.ts. Si el frontend la muestra,
//     tambien frontend/src/types/api.
//   - Para agregar un rol -> `Rol` aqui, PERMISOS_POR_ROL en
//     domain/permisos.ts y el check de la tabla administradores (migracion nueva).
//   - Para agregar un tipo de actor o resultado de auditoria ->
//     `ActorAuditoria` / `ResultadoAuditoria` aqui y el check
//     `resultado in (...)` de la tabla auditoria (migracion nueva).
// =====================================================================

/** [ROLES Y PERMISOS] Rol: roles posibles de un administrador (debe coincidir con el check `rol` de la tabla administradores). */
// [ROLES Y PERMISOS] roles posibles de un administrador
export type Rol = 'superadmin' | 'admin' | 'auditor';

/** [BASE DE DATOS] Administrador: fila de `administradores`. password_hash es bcrypt, nunca se devuelve al cliente. */
export interface Administrador {
  id: string;
  email: string;
  nombre: string;
  password_hash: string;
  rol: Rol;
  activo: boolean;
  created_at: Date;
}

/**
 * [AUTENTICACION] UsuarioAutenticado: identidad que sale del access token (JWT: sub, rol, sid).
 * Lo deja el middleware `crearAutenticar` en req.usuario (ver types/express.d.ts).
 */
// [AUTENTICACION] lo que el middleware deja en req.usuario despues de validar el token
export interface UsuarioAutenticado {
  id: string;
  rol: Rol;
  sesionId: string;
}

/** [TOKEN REFRESCO] Sesion: fila de `sesiones`. Solo guarda el HASH del refresh token; familia_id agrupa las rotaciones de un login. */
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

/** [BASE DE DATOS] Pregunta: fila de `preguntas`; `opciones` es un arreglo JSON de textos. */
export interface Pregunta {
  id: string;
  encuesta_id: string;
  texto: string;
  opciones: string[];
  orden: number;
}

/**
 * [BASE DE DATOS] Encuesta: fila de `encuestas`.
 * creado_por = duenio ([PROPIEDAD DEL RECURSO]); redes_permitidas = CIDR permitidos ([CIDR]);
 * version = control de concurrencia ([BLOQUEO OPTIMISTA]); total_votos = contador ([TABULACION]).
 */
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

/** [BASE DE DATOS] EncuestaConPreguntas: encuesta + sus preguntas (lo que devuelve EncuestasRepo). */
export interface EncuestaConPreguntas extends Encuesta {
  preguntas: Pregunta[];
}

/**
 * [VALIDACION] NuevaEncuesta: datos ya validados por Zod para crear una encuesta.
 * SI QUIERES CAMBIAR: agrega el campo aqui, a `crearEncuestaSchema` (schemas/index.ts) y a EncuestasRepositorio.crear.
 */
// [VALIDACION] datos ya validados por Zod para crear una encuesta
export interface NuevaEncuesta {
  titulo: string;
  descripcion: string;
  nombre: string;
  redes_permitidas: string[];
  preguntas: { texto: string; opciones: string[] }[];
}

/** [TOKEN DE VOTO] TokenVoto: fila de `tokens_voto` (un solo uso: usado_at != null => ya no sirve). */
// [TOKEN DE VOTO] fila de tokens_voto
export interface TokenVoto {
  id: string;
  encuesta_id: string;
  huella_hash: string;
  puntaje_riesgo: number;
  vence_at: Date;
  usado_at: Date | null;
}

/** [AUDITORIA] ResultadoAuditoria / ActorAuditoria: valores permitidos (el primero coincide con el check SQL de `auditoria.resultado`). */
// [AUDITORIA]
export type ResultadoAuditoria = 'ok' | 'rechazado' | 'error';
export type ActorAuditoria = 'superadmin' | 'admin' | 'auditor' | 'votante' | 'desconocido' | 'sistema';

/** [AUDITORIA] NuevoRegistroAuditoria: lo que un servicio pasa a `auditoria.registrar(...)`; el hash se calcula despues (domain/cadenaAuditoria.ts). */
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

/** [AUDITORIA] RegistroAuditoria: fila de `auditoria` ya guardada, con hash_anterior y hash de la cadena. */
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

/** [AUDITORIA] FiltroAuditoria: filtros de la consulta (los valida `filtroAuditoriaSchema` en schemas/index.ts; limite 1-500). */
export interface FiltroAuditoria {
  accion?: string | undefined;
  resultado?: ResultadoAuditoria | undefined;
  limite: number;
}
