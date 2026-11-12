// =====================================================================
// [SERVICIO] [AUTENTICACION] Login, refresh rotativo y cierre de sesion
//
// Flujo de doble token:
//  1. Login correcto => Access Token (JWT 15 min, va en el body y el front lo
//     guarda SOLO en memoria) + Refresh Token (aleatorio, va en cookie HttpOnly).
//  2. Cuando el access vence, el front llama /auth/refresh con la cookie.
//     El refresh se ROTA: el viejo queda revocado y se entrega uno nuevo.
//  3. Si alguien presenta un refresh ya rotado => posible robo => se revoca
//     toda la familia de sesiones.
//  4. [TOKEN REFRESCO] Revocacion de sesiones concurrentes: un login nuevo
//     cierra las sesiones abiertas anteriores del mismo admin.
// =====================================================================
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { AdministradoresRepo, SesionesRepo, Transaccionador } from '../domain/puertos.js';
import type { Administrador, Rol, UsuarioAutenticado } from '../domain/tipos.js';
import { AppError, noAutorizado } from '../utils/AppError.js';
import { sha256, tokenAleatorio } from '../utils/hash.js';
import { firmarAccessToken } from '../utils/jwt.js';
import type { AuditoriaService } from './auditoria.service.js';

// [SEGURIDAD] costo de bcrypt (2^12 rondas)
const COSTO_BCRYPT = 12;

export interface AdminPublico {
  id: string;
  email: string;
  nombre: string;
  rol: Rol;
}

export interface ResultadoSesion {
  accessToken: string;
  expiraEn: number;
  admin: AdminPublico;
  refreshToken: string;
  refreshVence: Date;
}

const publico = (a: Administrador): AdminPublico => ({ id: a.id, email: a.email, nombre: a.nombre, rol: a.rol });

export class AuthService {
  // [SEGURIDAD] hash de relleno: si el email no existe igual se ejecuta bcrypt,
  // asi el tiempo de respuesta no revela que correos estan registrados
  private hashRelleno: string | null = null;

  constructor(
    private readonly admins: AdministradoresRepo,
    private readonly sesiones: SesionesRepo,
    private readonly tx: Transaccionador,
    private readonly auditoria: AuditoriaService,
    private readonly refreshDias: number,
  ) {}

  static hashearClave(clave: string): Promise<string> {
    return bcrypt.hash(clave, COSTO_BCRYPT);
  }

  // ---------------------------------------------------------------------
  // [AUTENTICACION] login con email y clave
  // ---------------------------------------------------------------------
  async login(email: string, password: string, ipHash: string): Promise<ResultadoSesion> {
    const admin = await this.admins.buscarPorEmail(email);
    this.hashRelleno ??= await bcrypt.hash('relleno-no-es-una-clave', COSTO_BCRYPT);
    const coincide = await bcrypt.compare(password, admin?.password_hash ?? this.hashRelleno);

    if (!admin || !coincide || !admin.activo) {
      this.auditoria.registrar({
        accion: 'login_admin',
        actor: 'desconocido',
        ipHash,
        resultado: 'rechazado',
        detalle: { motivo: !admin || !coincide ? 'credenciales_invalidas' : 'cuenta_inactiva' },
      });
      throw noAutorizado('Correo o clave incorrectos');
    }

    const resultado = await this.tx.ejecutar(async (tx) => {
      // [TOKEN REFRESCO] revocacion de sesiones concurrentes
      const cerradas = await this.sesiones.revocarTodasDelAdmin(tx, admin.id, 'nuevo_login');
      const refreshToken = tokenAleatorio(48);
      const refreshVence = this.venceRefresh();
      const sesion = await this.sesiones.crear(tx, {
        adminId: admin.id,
        familiaId: randomUUID(),
        tokenHash: sha256(refreshToken),
        venceAt: refreshVence,
        ipHash,
      });
      return { refreshToken, refreshVence, sesionId: sesion.id, cerradas };
    });

    this.auditoria.registrar({
      accion: 'login_admin',
      actor: admin.rol,
      actorId: admin.id,
      ipHash,
      detalle: { sesiones_cerradas: resultado.cerradas },
    });

    const { token, expiraEn } = firmarAccessToken({ id: admin.id, rol: admin.rol, sesionId: resultado.sesionId });
    return {
      accessToken: token,
      expiraEn,
      admin: publico(admin),
      refreshToken: resultado.refreshToken,
      refreshVence: resultado.refreshVence,
    };
  }

  // ---------------------------------------------------------------------
  // [TOKEN REFRESCO] rotacion: entrega un refresh nuevo y revoca el usado
  // ---------------------------------------------------------------------
  async refrescar(refreshToken: string, ipHash: string): Promise<ResultadoSesion> {
    const resultado = await this.tx.ejecutar(async (tx) => {
      const sesion = await this.sesiones.buscarPorHashParaActualizar(tx, sha256(refreshToken));
      if (!sesion) return { tipo: 'invalido' as const };

      // [SEGURIDAD] reuso de un token ya rotado => se revoca toda la familia
      if (sesion.revocada_at) {
        if (sesion.motivo_revocacion === 'rotado') {
          await this.sesiones.revocarFamilia(tx, sesion.familia_id, 'reuso_detectado');
          return { tipo: 'reuso' as const, adminId: sesion.admin_id };
        }
        return { tipo: 'invalido' as const };
      }
      if (sesion.vence_at.getTime() <= Date.now()) return { tipo: 'invalido' as const };

      const admin = await this.admins.buscarPorId(sesion.admin_id);
      if (!admin?.activo) return { tipo: 'invalido' as const };

      const nuevoToken = tokenAleatorio(48);
      const refreshVence = this.venceRefresh();
      const nueva = await this.sesiones.crear(tx, {
        adminId: admin.id,
        familiaId: sesion.familia_id,
        tokenHash: sha256(nuevoToken),
        venceAt: refreshVence,
        ipHash,
      });
      await this.sesiones.revocar(tx, sesion.id, 'rotado', nueva.id);
      return { tipo: 'ok' as const, admin, nuevoToken, refreshVence, sesionId: nueva.id };
    });

    if (resultado.tipo === 'reuso') {
      this.auditoria.registrar({
        accion: 'reuso_refresh_token',
        actor: 'desconocido',
        actorId: resultado.adminId,
        ipHash,
        resultado: 'rechazado',
        detalle: { accion_tomada: 'familia_revocada' },
      });
      throw noAutorizado('Sesion invalidada por seguridad. Inicia sesion de nuevo');
    }
    if (resultado.tipo === 'invalido') throw noAutorizado('Sesion expirada');

    const { token, expiraEn } = firmarAccessToken({
      id: resultado.admin.id,
      rol: resultado.admin.rol,
      sesionId: resultado.sesionId,
    });
    return {
      accessToken: token,
      expiraEn,
      admin: publico(resultado.admin),
      refreshToken: resultado.nuevoToken,
      refreshVence: resultado.refreshVence,
    };
  }

  // [AUTENTICACION] cerrar la sesion actual
  async cerrarSesion(refreshToken: string | undefined, ipHash: string): Promise<void> {
    if (!refreshToken) return;
    const adminId = await this.tx.ejecutar(async (tx) => {
      const sesion = await this.sesiones.buscarPorHashParaActualizar(tx, sha256(refreshToken));
      if (!sesion || sesion.revocada_at) return null;
      await this.sesiones.revocar(tx, sesion.id, 'logout');
      return sesion.admin_id;
    });
    if (adminId) this.auditoria.registrar({ accion: 'logout_admin', actor: 'admin', actorId: adminId, ipHash });
  }

  // [TOKEN REFRESCO] cerrar TODAS las sesiones del admin (ej: perdio el portatil)
  async cerrarTodas(usuario: UsuarioAutenticado, ipHash: string): Promise<number> {
    const total = await this.tx.ejecutar((tx) => this.sesiones.revocarTodasDelAdmin(tx, usuario.id, 'cerrar_todas'));
    this.auditoria.registrar({
      accion: 'logout_todas',
      actor: usuario.rol,
      actorId: usuario.id,
      ipHash,
      detalle: { sesiones: total },
    });
    return total;
  }

  // [AUTENTICACION] el access token sigue valido solo si su sesion no fue revocada
  async sesionActiva(usuario: UsuarioAutenticado): Promise<boolean> {
    const sesion = await this.sesiones.buscarPorId(usuario.sesionId);
    if (!sesion || sesion.admin_id !== usuario.id) return false;
    // una sesion rotada sigue sirviendo para el access token emitido con ella hasta que este venza
    return sesion.revocada_at === null || sesion.motivo_revocacion === 'rotado';
  }

  async perfil(id: string): Promise<AdminPublico> {
    const admin = await this.admins.buscarPorId(id);
    if (!admin) throw new AppError('Administrador no encontrado', 404);
    return publico(admin);
  }

  // [MIGRACIONES] crea el superadmin inicial si no existe ningun administrador
  async asegurarSuperadminInicial(email: string | undefined, password: string | undefined): Promise<boolean> {
    if (!email || !password) return false;
    if ((await this.admins.contar()) > 0) return false;
    await this.admins.crear({
      email,
      nombre: 'Superadministrador',
      passwordHash: await AuthService.hashearClave(password),
      rol: 'superadmin',
    });
    return true;
  }

  private venceRefresh(): Date {
    return new Date(Date.now() + this.refreshDias * 24 * 60 * 60 * 1000);
  }
}
