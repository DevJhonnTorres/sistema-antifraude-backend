// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] Administradores
// Toda consulta usa parametros ($1, $2...) => sin inyeccion SQL.
// =====================================================================
import type { AdministradoresRepo, Ejecutor } from '../domain/puertos.js';
import type { Administrador, Rol } from '../domain/tipos.js';

export class AdministradoresRepositorio implements AdministradoresRepo {
  constructor(private readonly db: Ejecutor) {}

  async buscarPorEmail(email: string): Promise<Administrador | null> {
    const { rows } = await this.db.query<Administrador>('SELECT * FROM administradores WHERE email = $1 LIMIT 1', [
      email,
    ]);
    return rows[0] ?? null;
  }

  async buscarPorId(id: string): Promise<Administrador | null> {
    const { rows } = await this.db.query<Administrador>('SELECT * FROM administradores WHERE id = $1 LIMIT 1', [id]);
    return rows[0] ?? null;
  }

  async contar(): Promise<number> {
    const { rows } = await this.db.query<{ total: number }>('SELECT count(*)::int AS total FROM administradores');
    return rows[0]?.total ?? 0;
  }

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
