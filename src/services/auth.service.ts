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
//
// QUE HACE: toda la logica de sesion de los administradores: iniciar sesion,
//   renovarla sin pedir clave, cerrarla y comprobar que un access token siga
//   valido.
// COMO FUNCIONA:
//   1) login: busca el correo, compara la clave con bcrypt (siempre, aunque el
//      correo no exista), cierra sesiones previas, crea la sesion y firma el JWT.
//   2) refrescar: en una transaccion bloquea la sesion del refresh token
//      (FOR UPDATE), la rota o detecta reuso, y devuelve tokens nuevos.
//   3) sesionActiva: el middleware de autenticacion la llama en CADA peticion
//      para ver si la sesion del JWT sigue vigente.
// QUIEN LO USA: rutas /auth/* -> auth.controller.ts -> este servicio ->
//   AdministradoresRepositorio y SesionesRepositorio. Tambien
//   middlewares/autenticacion.ts (sesionActiva) y database/migrar.ts /
//   crearAdmin.ts (asegurarSuperadminInicial, hashearClave).
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar cuanto dura el access token -> variable ACCESS_TOKEN_MINUTOS
//     (config/env.ts, .env.example); la usa utils/jwt.ts:firmarAccessToken.
//     Para el refresh -> REFRESH_TOKEN_DIAS; llega aqui por constructor
//     (contenedor.ts) y se usa en `venceRefresh`.
//   - Para endurecer o aflojar bcrypt -> edita COSTO_BCRYPT (afecta solo a las
//     claves nuevas; las viejas siguen validas).
//   - Para permitir varias sesiones a la vez -> quita `revocarTodasDelAdmin`
//     de `login`.
//   - Para dejar un dato nuevo del admin en la respuesta del login -> edita
//     AdminPublico y `publico`, y TAMBIEN frontend/src/types/api.ts (AdminPublico).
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

/**
 * [AUTENTICACION] AdminPublico: datos del administrador que SI se pueden enviar al navegador (nunca password_hash).
 * SI QUIERES CAMBIAR: agrega el campo aqui, en `publico` y en frontend/src/types/api.ts (AdminPublico).
 */
export interface AdminPublico {
  id: string;
  email: string;
  nombre: string;
  rol: Rol;
}

/**
 * [TOKEN ACCESO] [TOKEN REFRESCO] ResultadoSesion: lo que devuelven login y refrescar al controlador.
 * COMO FUNCIONA: accessToken/expiraEn/admin van en el body JSON; refreshToken/refreshVence NUNCA van en el body,
 *   el controlador los pone en la cookie HttpOnly (auth.controller.ts:responderSesion).
 */
export interface ResultadoSesion {
  accessToken: string;
  expiraEn: number;
  admin: AdminPublico;
  refreshToken: string;
  refreshVence: Date;
}

// [AUTENTICACION] publico: recorta un Administrador a AdminPublico (sin hash de clave)
const publico = (a: Administrador): AdminPublico => ({ id: a.id, email: a.email, nombre: a.nombre, rol: a.rol });

/**
 * [SERVICIO] AuthService: login, refresh rotativo, logout y validacion de sesion.
 * COMO FUNCIONA: 1) recibe los repositorios de administradores y sesiones, el Transaccionador, la auditoria y la
 *   duracion del refresh en dias. 2) se crea en contenedor.ts.
 * RECIBE: AdministradoresRepo, SesionesRepo, Transaccionador, AuditoriaService, refreshDias / DEVUELVE: instancia.
 * SI QUIERES CAMBIAR: el cableado esta en contenedor.ts.
 */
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

  /**
   * [SEGURIDAD] hashearClave: convierte una clave en hash bcrypt (la clave nunca se guarda en claro).
   * RECIBE: clave en texto / DEVUELVE: Promise<string> con el hash. Lo usan crearAdmin.ts y tests/integracion/preparar.ts.
   * SI QUIERES CAMBIAR: el costo -> COSTO_BCRYPT.
   */
  static hashearClave(clave: string): Promise<string> {
    return bcrypt.hash(clave, COSTO_BCRYPT);
  }

  /**
   * [AUTENTICACION] login: valida correo y clave y abre una sesion nueva.
   * COMO FUNCIONA: 1) busca el admin por correo. 2) compara con bcrypt SIEMPRE (si no hay admin usa el hash de
   *   relleno, asi el tiempo no revela que correos existen). 3) si falla (correo, clave o cuenta inactiva) audita
   *   'login_admin' rechazado y lanza 401 con el mismo mensaje en todos los casos. 4) en una transaccion cierra las
   *   sesiones anteriores ('nuevo_login'), genera un refresh aleatorio (guarda solo su hash) y crea la sesion con una
   *   familia nueva. 5) audita el login (con cuantas sesiones cerro). 6) firma el access token (JWT) con el id de la sesion.
   * RECIBE: email, password, ipHash / DEVUELVE: ResultadoSesion.
   * LANZA: 401 NO_AUTORIZADO ("Correo o clave incorrectos"). Ruta: POST /api/auth/login.
   * SI QUIERES CAMBIAR: duracion del access -> ACCESS_TOKEN_MINUTOS; del refresh -> REFRESH_TOKEN_DIAS.
   */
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

    // [TRANSACCION] cerrar sesiones viejas + crear la nueva: todo o nada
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

  /**
   * [TOKEN REFRESCO] refrescar: rotacion del refresh token; entrega uno nuevo y revoca el usado.
   * COMO FUNCIONA: 1) en una transaccion busca la sesion por el hash del token con FOR UPDATE. 2) si no existe,
   *   esta revocada por otro motivo, vencio o el admin esta inactivo => invalido. 3) si esta revocada con motivo
   *   'rotado' (alguien reusa un token viejo = posible robo) => revoca TODA la familia y audita 'reuso_refresh_token'.
   *   4) si es valido, crea la sesion nueva en la misma familia y marca la vieja 'rotado'. 5) firma un access nuevo.
   * RECIBE: refreshToken (de la cookie), ipHash / DEVUELVE: ResultadoSesion.
   * LANZA: 401 NO_AUTORIZADO ("Sesion expirada" o "Sesion invalidada por seguridad..."). Ruta: POST /api/auth/refresh.
   * SI QUIERES CAMBIAR: la cookie se escribe en controllers/auth.controller.ts; el limite de peticiones en routes/index.ts (limiteRefresh).
   */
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

  /**
   * [AUTENTICACION] cerrarSesion: revoca la sesion del refresh token recibido (logout).
   * COMO FUNCIONA: 1) sin cookie no hace nada. 2) bloquea la sesion, y si existe y no estaba revocada la revoca con motivo 'logout'.
   *   3) audita 'logout_admin' solo si cerro algo. Nunca lanza error por token invalido (el logout siempre "funciona").
   * RECIBE: refreshToken | undefined, ipHash / DEVUELVE: void. Ruta: POST /api/auth/logout (204).
   */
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

  /**
   * [TOKEN REFRESCO] cerrarTodas: cierra TODAS las sesiones del admin (ej: perdio el portatil).
   * COMO FUNCIONA: 1) revocarTodasDelAdmin con motivo 'cerrar_todas'. 2) audita 'logout_todas' con el total.
   * RECIBE: UsuarioAutenticado, ipHash / DEVUELVE: numero de sesiones cerradas. Ruta: POST /api/auth/logout-todas.
   */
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

  /**
   * [AUTENTICACION] sesionActiva: el access token sigue valido solo si su sesion no fue revocada.
   * COMO FUNCIONA: 1) busca la sesion por el `sid` del token y comprueba que sea del mismo admin. 2) vale si no esta
   *   revocada o si fue revocada solo por rotacion ('rotado'): el access emitido antes del refresh vive hasta vencer.
   * RECIBE: UsuarioAutenticado / DEVUELVE: boolean. Lo llama middlewares/autenticacion.ts:crearAutenticar en cada peticion protegida.
   * SI QUIERES CAMBIAR: para que un refresh invalide de inmediato el access anterior, quita la excepcion 'rotado'
   *   (corre despues las pruebas de integracion de sesiones en tests/integracion/api.test.ts).
   */
  async sesionActiva(usuario: UsuarioAutenticado): Promise<boolean> {
    const sesion = await this.sesiones.buscarPorId(usuario.sesionId);
    if (!sesion || sesion.admin_id !== usuario.id) return false;
    // una sesion rotada sigue sirviendo para el access token emitido con ella hasta que este venza
    return sesion.revocada_at === null || sesion.motivo_revocacion === 'rotado';
  }

  /**
   * [AUTENTICACION] perfil: datos publicos del admin autenticado.
   * RECIBE: id del admin / DEVUELVE: AdminPublico / LANZA: 404 si ya no existe. Ruta: GET /api/auth/yo.
   */
  async perfil(id: string): Promise<AdminPublico> {
    const admin = await this.admins.buscarPorId(id);
    if (!admin) throw new AppError('Administrador no encontrado', 404);
    return publico(admin);
  }

  /**
   * [MIGRACIONES] asegurarSuperadminInicial: crea el superadmin inicial si no existe ningun administrador.
   * COMO FUNCIONA: 1) sin ADMIN_EMAIL/ADMIN_PASSWORD no hace nada. 2) si ya hay algun administrador, tampoco.
   *   3) si no, hashea la clave y crea un 'superadmin'.
   * RECIBE: email, password (de ADMIN_EMAIL / ADMIN_PASSWORD) / DEVUELVE: true si creo uno. Lo llama database/migrar.ts.
   */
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

  /** [TOKEN REFRESCO] venceRefresh: fecha de vencimiento de un refresh nuevo (ahora + refreshDias). SI QUIERES CAMBIAR: REFRESH_TOKEN_DIAS. */
  private venceRefresh(): Date {
    return new Date(Date.now() + this.refreshDias * 24 * 60 * 60 * 1000);
  }
}
