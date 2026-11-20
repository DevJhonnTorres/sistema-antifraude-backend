// =====================================================================
// [SERVICIO] [AUDITORIA] [COLA ASINCRONA] Registro y verificacion de la bitacora
//
// QUE HACE: es el unico punto por el que el resto del sistema deja huella en
//   la bitacora (`registrar`), y el que revisa que nadie la haya alterado
//   (`verificarIntegridad`).
// COMO FUNCIONA:
//   1) registrar() arma el registro con valores por defecto, toma el
//      correlation-id de la peticion actual y lo ENCOLA (no espera a la base).
//   2) La cola (concurrencia 1, ver contenedor.ts) ejecuta
//      repo.insertarEncadenado en orden, con reintentos.
//   3) verificarIntegridad() recorre la cadena por lotes y recalcula los hashes
//      con domain/cadenaAuditoria.ts:verificarLote.
// QUIEN LO USA: AuthService, EncuestasService y VotosService llaman
//   `auditoria.registrar(...)`. Las rutas GET /api/admin/auditoria y
//   /api/admin/auditoria/verificar -> auditoria.controller.ts -> este servicio
//   -> AuditoriaRepositorio (repositories/auditoria.repository.ts).
// SI QUIERES CAMBIAR ALGO:
//   - Para auditar una accion nueva (ej. 'editar_encuesta') -> llama
//     `this.auditoria.registrar({ accion: 'editar_encuesta', actor: usuario.rol, ... })`
//     en el servicio que la ejecuta. `accion` es texto libre; no hay que
//     declararla en otro lado. Para filtrarla en el front revisa
//     frontend/src/components/TablaAuditoria.vue.
//   - Para cambiar los valores por defecto de un registro -> edita el objeto
//     `registro` dentro de `registrar`.
//   - Para auditar de forma sincrona (esperar a que se guarde) -> cambia la
//     cola por una llamada directa a `repo.insertarEncadenado` en `registrar`
//     (la peticion se hara mas lenta; hoy se prefiere la cola).
// =====================================================================
import type { AuditoriaRepo } from '../domain/puertos.js';
import type { FiltroAuditoria, NuevoRegistroAuditoria, RegistroAuditoria } from '../domain/tipos.js';
import { HASH_GENESIS, verificarLote, type ResultadoVerificacion } from '../domain/cadenaAuditoria.js';
import type { ColaEnMemoria } from '../utils/cola.js';
import { correlationIdActual } from '../utils/contexto.js';
import { logger } from '../utils/logger.js';

/**
 * [AUDITORIA] DatosAuditoria: lo minimo que hay que pasar para registrar algo (accion y actor);
 * todo lo demas es opcional y tiene valor por defecto en `registrar`.
 * SI QUIERES CAMBIAR: los campos reales estan en NuevoRegistroAuditoria (domain/tipos.ts).
 */
export type DatosAuditoria = Pick<NuevoRegistroAuditoria, 'accion' | 'actor'> & Partial<NuevoRegistroAuditoria>;

/**
 * [SERVICIO] AuditoriaService: escribe (en cola) y verifica la bitacora encadenada.
 * COMO FUNCIONA: 1) recibe el repositorio (puerto AuditoriaRepo) y la cola por constructor.
 *   2) se crea una sola vez en contenedor.ts y se comparte con los demas servicios.
 * RECIBE: AuditoriaRepo, ColaEnMemoria / DEVUELVE: instancia.
 * SI QUIERES CAMBIAR: el cableado esta en contenedor.ts (colaAuditoria y auditoriaService).
 */
export class AuditoriaService {
  constructor(
    private readonly repo: AuditoriaRepo,
    private readonly cola: ColaEnMemoria,
  ) {}

  /**
   * [AUDITORIA] [COLA ASINCRONA] registrar: encola un registro de auditoria y la peticion responde sin esperar.
   * COMO FUNCIONA: 1) completa los valores por defecto (resultado 'ok', detalle vacio...) y los datos
   *   recibidos tienen prioridad (van al final del spread). 2) toma el correlationId AHORA (despues ya no
   *   estamos dentro de la peticion). 3) escribe un log JSON. 4) encola la insercion encadenada.
   * RECIBE: DatosAuditoria { accion, actor, entidad?, entidadId?, actorId?, ipHash?, resultado?, detalle? } / DEVUELVE: void.
   * LANZA: nunca (los fallos de la base los reintenta la cola; si se agotan, la cola los registra en el log).
   * SI QUIERES CAMBIAR: una accion nueva se audita llamando este metodo desde el servicio correspondiente.
   */
  registrar(datos: DatosAuditoria): void {
    const registro: NuevoRegistroAuditoria = {
      entidad: null,
      entidadId: null,
      actorId: null,
      ipHash: null,
      resultado: 'ok',
      detalle: {},
      correlationId: correlationIdActual(),
      ...datos,
    };
    logger.info('[AUDITORIA] evento', {
      accion: registro.accion,
      resultado: registro.resultado,
      actor: registro.actor,
    });
    this.cola.encolar(`auditoria:${registro.accion}`, () => this.repo.insertarEncadenado(registro));
  }

  /**
   * [AUDITORIA] listar: consulta la bitacora con filtros (accion, resultado, limite).
   * COMO FUNCIONA: delega en AuditoriaRepositorio.listar (el filtro ya viene validado por filtroAuditoriaSchema).
   * RECIBE: FiltroAuditoria / DEVUELVE: RegistroAuditoria[] (mas recientes primero).
   * SI QUIERES CAMBIAR: un filtro nuevo -> repositories/auditoria.repository.ts:listar y schemas/index.ts.
   */
  listar(filtro: FiltroAuditoria): Promise<RegistroAuditoria[]> {
    return this.repo.listar(filtro);
  }

  /**
   * [AUDITORIA] verificarIntegridad: recorre la cadena completa y dice si alguien altero un registro.
   * COMO FUNCIONA: 1) parte del HASH_GENESIS. 2) por cada lote de 500 llama verificarLote (recalcula el
   *   hash de cada fila y comprueba que enlace con el anterior). 3) en el primer fallo devuelve cual
   *   registro se rompio y por que. 4) si llega al final, integra: true.
   * RECIBE: nada / DEVUELVE: ResultadoVerificacion { integra, registrosRevisados, primerRegistroRoto, motivo }.
   * LANZA: nada propio (un error de base de datos sube al manejador global).
   * SI QUIERES CAMBIAR: el algoritmo del hash esta en domain/cadenaAuditoria.ts; el endpoint, en
   *   controllers/auditoria.controller.ts:verificar.
   */
  async verificarIntegridad(): Promise<ResultadoVerificacion> {
    let hashPrevio = HASH_GENESIS;
    let revisados = 0;
    for await (const lote of this.repo.recorrerEnOrden()) {
      const resultado = verificarLote(lote, hashPrevio);
      if (!resultado.ok) {
        return {
          integra: false,
          registrosRevisados: revisados,
          primerRegistroRoto: resultado.id,
          motivo: resultado.motivo,
        };
      }
      hashPrevio = resultado.ultimoHash;
      revisados += lote.length;
    }
    return { integra: true, registrosRevisados: revisados, primerRegistroRoto: null, motivo: null };
  }
}
