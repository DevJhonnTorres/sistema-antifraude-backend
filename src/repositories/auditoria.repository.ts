// =====================================================================
// [REPOSITORIO] [BASE DE DATOS] [AUDITORIA] [SQL] Bitacora encadenada
//
// QUE HACE: guarda, lista y recorre la tabla `auditoria` (bitacora de solo
//   insercion donde cada fila lleva el hash de la anterior).
// COMO FUNCIONA:
//   1) insertarEncadenado abre su propia transaccion y toma un candado
//      advisory para que solo UNA insercion a la vez lea el "ultimo hash".
//   2) Calcula el hash nuevo con domain/cadenaAuditoria.ts y hace el INSERT.
//   3) listar filtra por accion/resultado; recorrerEnOrden entrega la cadena
//      completa por lotes para que el servicio la verifique.
// QUIEN LO USA: AuditoriaService (services/auditoria.service.ts), que a su vez
//   lo llaman todos los servicios via `auditoria.registrar(...)` y la ruta
//   GET /api/admin/auditoria -> auditoria.controller.ts -> AuditoriaService.
// SI QUIERES CAMBIAR ALGO:
//   - Para guardar un dato extra en cada registro (ej. user-agent) -> crea
//     una migracion nueva que agregue la columna a `auditoria`, suma el campo
//     a NuevoRegistroAuditoria/RegistroAuditoria (domain/tipos.ts), al INSERT
//     de `insertarEncadenado` y a `calcularHashAuditoria`
//     (domain/cadenaAuditoria.ts) para que entre en el hash. OJO: cambiar el
//     calculo del hash invalida la verificacion de los registros viejos.
//   - Para agregar otro filtro a la consulta (ej. por actor) -> edita `listar`,
//     `filtroAuditoriaSchema` (schemas/index.ts) y `FiltroAuditoria`
//     (domain/tipos.ts).
//   - Para cambiar el tamano de lote de la verificacion -> edita el LIMIT 500
//     de `recorrerEnOrden`.
// =====================================================================
import type { Pool } from 'pg';
import type { AuditoriaRepo } from '../domain/puertos.js';
import type { FiltroAuditoria, NuevoRegistroAuditoria, RegistroAuditoria } from '../domain/tipos.js';
import { calcularHashAuditoria, HASH_GENESIS } from '../domain/cadenaAuditoria.js';

// [BLOQUEO PESIMISTA] numero fijo para el candado de la cadena de auditoria
// (migrar.ts usa otro numero, 734_002, para que no se pisen)
const CANDADO_AUDITORIA = 734_001;

/**
 * [REPOSITORIO] AuditoriaRepositorio: implementacion PostgreSQL del puerto AuditoriaRepo.
 * COMO FUNCIONA: 1) recibe el Pool (no un Ejecutor) porque necesita abrir su propia transaccion
 *   con un cliente dedicado. 2) expone insertarEncadenado, listar y recorrerEnOrden.
 * RECIBE: Pool de pg / DEVUELVE: instancia para AuditoriaService.
 * SI QUIERES CAMBIAR: la interfaz esta en domain/puertos.ts (AuditoriaRepo); el cableado, en contenedor.ts.
 */
export class AuditoriaRepositorio implements AuditoriaRepo {
  constructor(private readonly pool: Pool) {}

  /**
   * [AUDITORIA] [TRANSACCION] insertarEncadenado: inserta un registro enlazado al hash del anterior.
   * COMO FUNCIONA: 1) toma un cliente del pool y hace BEGIN. 2) pg_advisory_xact_lock serializa las
   *   inserciones (si no, dos registros leerian el mismo "ultimo hash" y la cadena se bifurcaria).
   *   3) lee el ultimo hash (ORDER BY id DESC LIMIT 1, usa la primary key) o HASH_GENESIS si esta vacia.
   *   4) calcula el hash nuevo y hace INSERT. 5) COMMIT; ante error hace ROLLBACK y relanza.
   * RECIBE: NuevoRegistroAuditoria / DEVUELVE: void.
   * LANZA: el error de pg (la cola de auditoria lo reintenta hasta 3 veces, ver contenedor.ts).
   * SI QUIERES CAMBIAR: que se guarda -> migracion + domain/cadenaAuditoria.ts + este INSERT.
   */
  async insertarEncadenado(registro: NuevoRegistroAuditoria): Promise<void> {
    const cliente = await this.pool.connect();
    try {
      await cliente.query('BEGIN');
      // [BLOQUEO PESIMISTA] candado advisory de transaccion: se libera solo en COMMIT/ROLLBACK
      await cliente.query('SELECT pg_advisory_xact_lock($1)', [CANDADO_AUDITORIA]);
      // [SQL] ultimo hash de la cadena (el id es autoincremental, el mayor es el mas reciente)
      const { rows } = await cliente.query<{ hash: string }>('SELECT hash FROM auditoria ORDER BY id DESC LIMIT 1');
      const hashAnterior = rows[0]?.hash ?? HASH_GENESIS;
      const creadoEn = new Date();
      const hash = calcularHashAuditoria(hashAnterior, { ...registro, creadoEn });

      // [SQL] INSERT en `auditoria`; el trigger auditoria_inmutable (migracion 001) impide UPDATE/DELETE despues

      await cliente.query(
        `INSERT INTO auditoria
           (created_at, accion, entidad, entidad_id, actor, actor_id, ip_hash, resultado, detalle, correlation_id, hash_anterior, hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          creadoEn,
          registro.accion,
          registro.entidad,
          registro.entidadId,
          registro.actor,
          registro.actorId,
          registro.ipHash,
          registro.resultado,
          JSON.stringify(registro.detalle),
          registro.correlationId,
          hashAnterior,
          hash,
        ],
      );
      await cliente.query('COMMIT');
    } catch (err) {
      await cliente.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      cliente.release();
    }
  }

  /**
   * [SQL] listar: devuelve los registros mas recientes, con filtros opcionales.
   * COMO FUNCIONA: 1) arma el WHERE solo con los filtros recibidos (cada valor va como $n, nunca
   *   concatenado => sin inyeccion SQL). 2) ORDER BY id DESC (mas nuevo primero) y LIMIT $n.
   * RECIBE: { accion?, resultado?, limite } (validado por filtroAuditoriaSchema, maximo 500) / DEVUELVE: RegistroAuditoria[].
   * SI QUIERES CAMBIAR: un filtro nuevo -> aqui, schemas/index.ts:filtroAuditoriaSchema y domain/tipos.ts:FiltroAuditoria.
   */
  async listar({ accion, resultado, limite }: FiltroAuditoria): Promise<RegistroAuditoria[]> {
    const params: unknown[] = [];
    const where: string[] = [];
    if (accion) {
      params.push(accion);
      where.push(`accion = $${params.length}`);
    }
    if (resultado) {
      params.push(resultado);
      where.push(`resultado = $${params.length}`);
    }
    params.push(limite);
    const { rows } = await this.pool.query<RegistroAuditoria>(
      `SELECT * FROM auditoria ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY id DESC LIMIT $${params.length}`,
      params,
    );
    return rows;
  }

  /**
   * [AUDITORIA] recorrerEnOrden: generador que entrega la bitacora completa en orden, por lotes de 500.
   * COMO FUNCIONA: 1) pagina por clave (WHERE id > ultimoId ORDER BY id ASC LIMIT 500, usa la primary
   *   key; es mas barato que OFFSET). 2) cada `yield` entrega un lote. 3) termina cuando no quedan filas.
   * RECIBE: nada / DEVUELVE: AsyncGenerator de lotes de RegistroAuditoria.
   * SI QUIERES CAMBIAR: lo consume AuditoriaService.verificarIntegridad (services/auditoria.service.ts).
   */
  async *recorrerEnOrden(): AsyncGenerator<RegistroAuditoria[]> {
    let ultimoId = '0';
    for (;;) {
      const { rows } = await this.pool.query<RegistroAuditoria>(
        'SELECT * FROM auditoria WHERE id > $1 ORDER BY id ASC LIMIT 500',
        [ultimoId],
      );
      if (rows.length === 0) return;
      yield rows;
      ultimoId = rows[rows.length - 1]?.id ?? ultimoId;
    }
  }
}
