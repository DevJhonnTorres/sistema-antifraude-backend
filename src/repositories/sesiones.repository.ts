// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] [TOKEN REFRESCO] [SQL] Sesiones de admin
//
// QUE HACE: guarda en la tabla `sesiones` un registro por cada refresh token
//   emitido (solo su hash) y permite rotarlo, revocarlo y limpiarlo.
// COMO FUNCIONA:
//   1) Cada login crea una sesion con una `familia_id` nueva; cada refresh crea
//      una sesion hija en la misma familia y marca la anterior como 'rotado'.
//   2) Reusar un token 'rotado' => revocarFamilia cierra toda la cadena.
//   3) El refresh se busca con SELECT ... FOR UPDATE para evitar carreras.
//   4) Un access token solo sirve si su sesion (`sid` del JWT) sigue valida:
//      lo comprueba AuthService.sesionActiva con buscarPorId.
// QUIEN LO USA: AuthService (services/auth.service.ts) desde las rutas
//   /auth/login, /auth/refresh, /auth/logout y /auth/logout-todas
//   (auth.controller.ts); y contenedor.ts (programarLimpieza -> eliminarVencidas).
// SI QUIERES CAMBIAR ALGO:
//   - Para permitir varias sesiones a la vez (no cerrar las anteriores al
//     hacer login) -> quita la llamada a `revocarTodasDelAdmin` dentro de
//     AuthService.login; aqui no cambia nada.
//   - Para cambiar cuanto dura la sesion -> no es aqui: variable
//     REFRESH_TOKEN_DIAS (config/env.ts, .env.example); AuthService la usa en venceRefresh.
//   - Para conservar sesiones vencidas mas tiempo -> edita el interval '1 day'
//     de `eliminarVencidas`.
// =====================================================================
import type { Ejecutor, SesionesRepo } from '../domain/puertos.js';
import type { Sesion } from '../domain/tipos.js';

/**
 * [REPOSITORIO] SesionesRepositorio: implementacion PostgreSQL del puerto SesionesRepo.
 * COMO FUNCIONA: 1) guarda el Ejecutor (pool). 2) los metodos que escriben reciben `tx` para
 *   quedar dentro de la transaccion del servicio.
 * RECIBE: un Ejecutor (pool) / DEVUELVE: instancia para AuthService.
 * SI QUIERES CAMBIAR: la interfaz esta en domain/puertos.ts (SesionesRepo); el cableado, en contenedor.ts.
 */
export class SesionesRepositorio implements SesionesRepo {
  constructor(private readonly db: Ejecutor) {}

  /**
   * [TOKEN REFRESCO] [SQL] crear: inserta una sesion (un refresh token nuevo, guardado como hash).
   * COMO FUNCIONA: INSERT en `sesiones` con RETURNING *. `token_hash` es unique (migracion 001), por lo
   *   que ademas sirve de indice para buscar por hash despues.
   * RECIBE: tx, { adminId, familiaId, tokenHash (sha256), venceAt, ipHash } / DEVUELVE: la Sesion creada.
   * LANZA: Error generico si no devuelve fila.
   * SI QUIERES CAMBIAR: una columna nueva (ej. user-agent) -> migracion, `Sesion` en domain/tipos.ts y este INSERT.
   */
  async crear(
    tx: Ejecutor,
    datos: { adminId: string; familiaId: string; tokenHash: string; venceAt: Date; ipHash: string | null },
  ): Promise<Sesion> {
    const { rows } = await tx.query<Sesion>(
      `INSERT INTO sesiones (admin_id, familia_id, token_hash, vence_at, ip_hash)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [datos.adminId, datos.familiaId, datos.tokenHash, datos.venceAt, datos.ipHash],
    );
    const sesion = rows[0];
    if (!sesion) throw new Error('No se pudo crear la sesion');
    return sesion;
  }

  /**
   * [BLOQUEO PESIMISTA] [SQL] buscarPorHashParaActualizar: busca la sesion por hash y la bloquea.
   * COMO FUNCIONA: SELECT ... WHERE token_hash = $1 FOR UPDATE (aprovecha el unique de token_hash).
   *   Si llegan dos refresh con el mismo token a la vez, el segundo espera al primero y ve la sesion
   *   ya rotada (=> reuso detectado y se revoca la familia).
   * RECIBE: tx (obligatorio: el candado dura hasta el COMMIT), tokenHash / DEVUELVE: Sesion o null.
   * SI QUIERES CAMBIAR: lo usan AuthService.refrescar y AuthService.cerrarSesion.
   */
  async buscarPorHashParaActualizar(tx: Ejecutor, tokenHash: string): Promise<Sesion | null> {
    const { rows } = await tx.query<Sesion>('SELECT * FROM sesiones WHERE token_hash = $1 FOR UPDATE', [tokenHash]);
    return rows[0] ?? null;
  }

  /**
   * [SQL] buscarPorId: trae una sesion por su uuid (sin bloquear).
   * COMO FUNCIONA: SELECT por primary key. Se ejecuta en CADA peticion autenticada (via
   *   AuthService.sesionActiva desde middlewares/autenticacion.ts), por eso es una consulta simple.
   * RECIBE: id (el `sid` del access token) / DEVUELVE: Sesion o null.
   */
  async buscarPorId(id: string): Promise<Sesion | null> {
    const { rows } = await this.db.query<Sesion>('SELECT * FROM sesiones WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  /**
   * [TOKEN REFRESCO] [SQL] revocar: marca UNA sesion como revocada.
   * COMO FUNCIONA: UPDATE ... WHERE id = $1 AND revocada_at IS NULL (no pisa una revocacion anterior).
   *   Guarda el motivo ('rotado', 'logout'...) y, si aplica, la sesion que la reemplaza.
   * RECIBE: tx, id, motivo, reemplazadaPor? / DEVUELVE: void.
   * SI QUIERES CAMBIAR: los motivos que cuentan como "sesion aun valida" estan en AuthService.sesionActiva ('rotado').
   */
  async revocar(tx: Ejecutor, id: string, motivo: string, reemplazadaPor?: string): Promise<void> {
    await tx.query(
      `UPDATE sesiones SET revocada_at = now(), motivo_revocacion = $2, reemplazada_por = $3
       WHERE id = $1 AND revocada_at IS NULL`,
      [id, motivo, reemplazadaPor ?? null],
    );
  }

  /**
   * [TOKEN REFRESCO] [SQL] revocarFamilia: cierra todas las sesiones de una familia (deteccion de robo).
   * COMO FUNCIONA: UPDATE ... WHERE familia_id = $1 AND (revocada_at IS NULL OR motivo_revocacion = 'rotado').
   *   Incluye las 'rotado' para que sus access tokens tambien dejen de servir (sesionActiva).
   * RECIBE: tx, familiaId, motivo / DEVUELVE: cuantas filas cambio.
   * SI QUIERES CAMBIAR: la llama AuthService.refrescar con el motivo 'reuso_detectado'.
   */
  async revocarFamilia(tx: Ejecutor, familiaId: string, motivo: string): Promise<number> {
    const { rowCount } = await tx.query(
      `UPDATE sesiones SET revocada_at = COALESCE(revocada_at, now()), motivo_revocacion = $2
       WHERE familia_id = $1 AND (revocada_at IS NULL OR motivo_revocacion = 'rotado')`,
      [familiaId, motivo],
    );
    return rowCount ?? 0;
  }

  /**
   * [TOKEN REFRESCO] [SQL] revocarTodasDelAdmin: revocacion de sesiones concurrentes.
   * COMO FUNCIONA: UPDATE ... WHERE admin_id = $1 AND (revocada_at IS NULL OR motivo_revocacion = 'rotado'):
   *   cierra todas las sesiones abiertas del admin (tambien las ya rotadas, para que sus access tokens
   *   dejen de servir de inmediato). Usa el indice sesiones_activas_por_admin de la migracion 001.
   * RECIBE: tx, adminId, motivo ('nuevo_login' o 'cerrar_todas') / DEVUELVE: cuantas sesiones cerro.
   * SI QUIERES CAMBIAR: la llaman AuthService.login y AuthService.cerrarTodas.
   */
  async revocarTodasDelAdmin(tx: Ejecutor, adminId: string, motivo: string): Promise<number> {
    const { rowCount } = await tx.query(
      `UPDATE sesiones SET revocada_at = COALESCE(revocada_at, now()), motivo_revocacion = $2
       WHERE admin_id = $1 AND (revocada_at IS NULL OR motivo_revocacion = 'rotado')`,
      [adminId, motivo],
    );
    return rowCount ?? 0;
  }

  /**
   * [COLA ASINCRONA] [SQL] eliminarVencidas: limpieza de sesiones vencidas hace mas de 1 dia.
   * COMO FUNCIONA: DELETE ... WHERE vence_at < now() - interval '1 day'. Lo ejecuta la cola de
   *   mantenimiento (contenedor.ts: programarLimpieza).
   * RECIBE: nada / DEVUELVE: cuantas filas borro.
   * SI QUIERES CAMBIAR: la frecuencia (cada 15 min) esta en server.ts (setInterval de programarLimpieza).
   */
  async eliminarVencidas(): Promise<number> {
    const { rowCount } = await this.db.query(`DELETE FROM sesiones WHERE vence_at < now() - interval '1 day'`);
    return rowCount ?? 0;
  }
}
