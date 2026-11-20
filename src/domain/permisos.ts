// =====================================================================
// [ROLES Y PERMISOS] [PROPIEDAD DEL RECURSO] RBAC y ABAC: que puede hacer cada rol
// RBAC: que puede hacer cada rol
// ABAC: ademas del rol, se revisa si la encuesta es suya
//
// QUE HACE: define la matriz rol -> permisos y dos funciones para consultarla:
// una por rol (`tienePermiso`) y otra que ademas mira si la encuesta es del usuario.
// COMO FUNCIONA:
//   1) `Permiso` es la lista cerrada de acciones posibles ("recurso:accion").
//   2) `PERMISOS_POR_ROL` dice que permisos tiene cada `Rol`.
//   3) `tienePermiso` mira solo el rol (RBAC).
//   4) `puedeSobreEncuesta` exige el permiso Y que la encuesta sea suya
//      (creado_por), salvo que el rol tenga 'encuestas:todas' (ABAC).
// QUIEN LO USA: src/middlewares/autenticacion.ts (`requierePermiso`),
//   src/services/encuestas.service.ts (`obtenerConPermiso`, listados), y los
//   permisos se aplican por ruta en src/routes/index.ts. El frontend tiene una
//   COPIA solo para mostrar/ocultar botones: frontend/src/utils/permisos.ts.
// SI QUIERES CAMBIAR ALGO:
//   - Para agregar un permiso nuevo (ej: 'encuestas:exportar') -> agregalo al
//     tipo `Permiso`, a los roles que lo tengan en `PERMISOS_POR_ROL`, exigelo
//     en la ruta con `requierePermiso('encuestas:exportar')` en
//     src/routes/index.ts y TAMBIEN copialo en frontend/src/utils/permisos.ts
//     (la UI solo oculta botones; la seguridad real es la del backend).
//   - Para agregar un rol nuevo (ej: 'moderador') -> agregalo al tipo `Rol` en
//     domain/tipos.ts, a `PERMISOS_POR_ROL` aqui, al enum de `crearAdmin.ts`
//     y de `esquemaPayload` en utils/jwt.ts, a `ActorAuditoria` en tipos.ts, y
//     crea una migracion que amplie el check `rol in (...)` de la tabla
//     administradores (migrations/00N_*.sql; nunca edites la 001).
//     En el frontend: Rol en types/api y frontend/src/utils/permisos.ts.
//   - Para que un rol vea las encuestas de todos -> dale 'encuestas:todas'.
//   - Para quitar a un rol la posibilidad de borrar -> quita
//     'encuestas:eliminar' de su arreglo (y del frontend).
// =====================================================================
import type { Encuesta, Rol, UsuarioAutenticado } from './tipos.js';

/**
 * [ROLES Y PERMISOS] Permiso: lista cerrada de permisos ("recurso:accion").
 * 'encuestas:todas' es especial: permite ver/gestionar encuestas de OTROS admins (salta la regla de propiedad).
 * SI QUIERES CAMBIAR: agrega el literal aqui y en PERMISOS_POR_ROL; copialo en frontend/src/utils/permisos.ts.
 */
export type Permiso =
  | 'encuestas:leer'
  | 'encuestas:crear'
  | 'encuestas:editar'
  | 'encuestas:eliminar'
  | 'resultados:leer'
  | 'auditoria:leer'
  | 'auditoria:verificar'
  | 'encuestas:todas'; // ver/gestionar encuestas de otros admins

/**
 * [ROLES Y PERMISOS] PERMISOS_POR_ROL: matriz de permisos por rol.
 * superadmin = todo; admin = gestiona SUS encuestas y ve resultados; auditor = solo lectura + auditoria sobre todo.
 * SI QUIERES CAMBIAR: edita el arreglo del rol (es la unica fuente de verdad del backend) y su copia en el frontend.
 */
// [ROLES Y PERMISOS] matriz de permisos por rol
export const PERMISOS_POR_ROL: Readonly<Record<Rol, readonly Permiso[]>> = {
  superadmin: [
    'encuestas:leer',
    'encuestas:crear',
    'encuestas:editar',
    'encuestas:eliminar',
    'resultados:leer',
    'auditoria:leer',
    'auditoria:verificar',
    'encuestas:todas',
  ],
  admin: ['encuestas:leer', 'encuestas:crear', 'encuestas:editar', 'encuestas:eliminar', 'resultados:leer'],
  auditor: ['encuestas:leer', 'resultados:leer', 'auditoria:leer', 'auditoria:verificar', 'encuestas:todas'],
};

/**
 * [ROLES Y PERMISOS] tienePermiso (RBAC): true si el rol incluye el permiso en PERMISOS_POR_ROL.
 * RECIBE: rol, permiso. DEVUELVE: boolean. SI QUIERES CAMBIAR: la matriz de arriba.
 */
export const tienePermiso = (rol: Rol, permiso: Permiso): boolean => PERMISOS_POR_ROL[rol].includes(permiso);

// ---------------------------------------------------------------------
// [PROPIEDAD DEL RECURSO] Puede este usuario hacer <permiso> sobre <encuesta>?
// - Necesita el permiso del rol.
// - Si no tiene 'encuestas:todas', la encuesta debe ser suya (creado_por).
// - El auditor puede LEER todo, pero nunca editar ni eliminar (no tiene esos permisos).
// ---------------------------------------------------------------------
/**
 * [PROPIEDAD DEL RECURSO] puedeSobreEncuesta (ABAC): decide si el usuario puede hacer <permiso> sobre ESTA encuesta.
 * COMO FUNCIONA: 1) sin el permiso del rol -> false 2) con 'encuestas:todas' -> true 3) si no, solo si creado_por == usuario.id.
 * RECIBE: usuario (id, rol), encuesta (creado_por), permiso. DEVUELVE: boolean
 *   (el servicio lo convierte en 403 PROHIBIDO / 404 segun el caso).
 * SI QUIERES CAMBIAR: la regla de propiedad (ej: equipos) -> aqui; quien salta la regla -> da/quita 'encuestas:todas'.
 */
export const puedeSobreEncuesta = (
  usuario: Pick<UsuarioAutenticado, 'id' | 'rol'>,
  encuesta: Pick<Encuesta, 'creado_por'>,
  permiso: Permiso,
): boolean => {
  if (!tienePermiso(usuario.rol, permiso)) return false;
  if (tienePermiso(usuario.rol, 'encuestas:todas')) return true;
  return encuesta.creado_por === usuario.id;
};
