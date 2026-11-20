// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] [SQL] Administradores
// Toda consulta usa parametros ($1, $2...) => sin inyeccion SQL.
//
// QUE HACE: lee y crea filas de la tabla `administradores` (las cuentas que
//   inician sesion en el panel: superadmin, admin, auditor).
// COMO FUNCIONA:
//   1) Recibe un `Ejecutor` (el pool de pg) por constructor.
//   2) Cada metodo ejecuta UNA consulta SQL parametrizada.
//   3) Devuelve el objeto `Administrador` o null si no existe.
// QUIEN LO USA: ruta /auth/login -> auth.controller.ts -> AuthService
//   (login, refrescar, perfil, asegurarSuperadminInicial) -> este repositorio.
//   Se instancia en contenedor.ts y tambien en tests/integracion/preparar.ts.
// SI QUIERES CAMBIAR ALGO:
//   - Para agregar una columna (ej. telefono) a los administradores -> crea
//     migrations/00N_*.sql, agrega el campo a `Administrador` en domain/tipos.ts
//     y a la lista de columnas del INSERT en `crear`. Los SELECT usan `*`,
//     asi que no hace falta tocarlos.
//   - Para permitir login por otro dato (ej. usuario en vez de email) -> edita
//     `buscarPorEmail` y TAMBIEN `loginSchema` en schemas/index.ts y el
//     formulario del front (src/views/AdminLoginView.vue).
//   - Para guardar el correo siempre en minusculas -> ya lo hace `crear`
//     (toLowerCase) y la migracion 001 lo exige con un check; el login lo
//     normaliza en `loginSchema` (toLowerCase).
// =====================================================================
import type { AdministradoresRepo, Ejecutor } from '../domain/puertos.js';
import type { Administrador, Rol } from '../domain/tipos.js';

/**
 * [REPOSITORIO] AdministradoresRepositorio: implementacion PostgreSQL del puerto AdministradoresRepo.
 * COMO FUNCIONA: 1) guarda el Ejecutor recibido. 2) cada metodo hace una consulta a `administradores`.
 * RECIBE: un Ejecutor (pool) / DEVUELVE: instancia lista para inyectar en AuthService.
 * SI QUIERES CAMBIAR: la interfaz que cumple esta en domain/puertos.ts (AdministradoresRepo); el cableado, en contenedor.ts.
 */
export class AdministradoresRepositorio implements AdministradoresRepo {
  constructor(private readonly db: Ejecutor) {}

  /**
   * [SQL] buscarPorEmail: trae un administrador por su correo.
   * COMO FUNCIONA: 1) SELECT * FROM administradores WHERE email = $1. 2) el email es `unique`
   *   en la migracion 001, por eso usa el indice unico implicito y LIMIT 1 es solo defensivo.
   * RECIBE: email (ya en minusculas por loginSchema) / DEVUELVE: Administrador o null.
   * SI QUIERES CAMBIAR: la logica de login esta en services/auth.service.ts:login.
   */
  async buscarPorEmail(email: string): Promise<Administrador | null> {
    const { rows } = await this.db.query<Administrador>('SELECT * FROM administradores WHERE email = $1 LIMIT 1', [
      email,
    ]);
    return rows[0] ?? null;
  }

  /**
   * [SQL] buscarPorId: trae un administrador por su uuid (clave primaria).
   * COMO FUNCIONA: SELECT por `id` (indice de la primary key).
   * RECIBE: id uuid / DEVUELVE: Administrador o null.
   * SI QUIERES CAMBIAR: lo usan AuthService.refrescar y AuthService.perfil.
   */
  async buscarPorId(id: string): Promise<Administrador | null> {
    const { rows } = await this.db.query<Administrador>('SELECT * FROM administradores WHERE id = $1 LIMIT 1', [id]);
    return rows[0] ?? null;
  }

  /**
   * [SQL] contar: cuantos administradores existen en total.
   * COMO FUNCIONA: count(*)::int (se castea a int porque pg devuelve bigint como texto).
   * RECIBE: nada / DEVUELVE: numero (0 si la tabla esta vacia).
   * SI QUIERES CAMBIAR: lo usa AuthService.asegurarSuperadminInicial para crear el primer superadmin.
   */
  async contar(): Promise<number> {
    const { rows } = await this.db.query<{ total: number }>('SELECT count(*)::int AS total FROM administradores');
    return rows[0]?.total ?? 0;
  }

  /**
   * [SQL] crear: inserta un administrador nuevo y devuelve la fila creada.
   * COMO FUNCIONA: 1) INSERT con RETURNING * (evita un SELECT extra). 2) el email se guarda en minusculas
   *   (la migracion 001 tiene check email = lower(email)). 3) si el email ya existe, PostgreSQL lanza 23505.
   * RECIBE: { email, nombre, passwordHash (bcrypt), rol } / DEVUELVE: Administrador creado.
   * LANZA: Error generico si el INSERT no devuelve fila (no deberia pasar).
   * SI QUIERES CAMBIAR: para un rol nuevo ve a domain/tipos.ts (Rol) y a la guia (receta de roles).
   */
  async crear(datos: { email: string; nombre: string; passwordHash: string; rol: Rol }): Promise<Administrador> {
    const { rows } = await this.db.query<Administrador>(
      `INSERT INTO administradores (email, nombre, password_hash, rol) VALUES ($1, $2, $3, $4) RETURNING *`,
      [datos.email.toLowerCase(), datos.nombre, datos.passwordHash, datos.rol],
    );
    const creado = rows[0];
    if (!creado) throw new Error('No se pudo crear el administrador');
    return creado;
  }
}
