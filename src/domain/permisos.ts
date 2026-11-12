// =====================================================================
// [ROLES Y PERMISOS] RBAC: que puede hacer cada rol
// [PROPIEDAD DEL RECURSO] ABAC: ademas del rol, se revisa si la encuesta es suya
// =====================================================================
import type { Encuesta, Rol, UsuarioAutenticado } from './tipos.js';

export type Permiso =
  | 'encuestas:leer'
  | 'encuestas:crear'
  | 'encuestas:editar'
  | 'encuestas:eliminar'
  | 'resultados:leer'
  | 'auditoria:leer'
  | 'auditoria:verificar'
  | 'encuestas:todas'; // ver/gestionar encuestas de otros admins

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

export const tienePermiso = (rol: Rol, permiso: Permiso): boolean => PERMISOS_POR_ROL[rol].includes(permiso);

// ---------------------------------------------------------------------
// [PROPIEDAD DEL RECURSO] Puede este usuario hacer <permiso> sobre <encuesta>?
// - Necesita el permiso del rol.
// - Si no tiene 'encuestas:todas', la encuesta debe ser suya (creado_por).
// - El auditor puede LEER todo, pero nunca editar ni eliminar (no tiene esos permisos).
// ---------------------------------------------------------------------
export const puedeSobreEncuesta = (
  usuario: Pick<UsuarioAutenticado, 'id' | 'rol'>,
  encuesta: Pick<Encuesta, 'creado_por'>,
  permiso: Permiso,
): boolean => {
  if (!tienePermiso(usuario.rol, permiso)) return false;
  if (tienePermiso(usuario.rol, 'encuestas:todas')) return true;
  return encuesta.creado_por === usuario.id;
};
