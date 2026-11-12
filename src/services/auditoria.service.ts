// =====================================================================
// [SERVICIO] [AUDITORIA] Registro y verificacion de la bitacora
// =====================================================================
import type { AuditoriaRepo } from '../domain/puertos.js';
import type { FiltroAuditoria, NuevoRegistroAuditoria, RegistroAuditoria } from '../domain/tipos.js';
import { HASH_GENESIS, verificarLote, type ResultadoVerificacion } from '../domain/cadenaAuditoria.js';
import type { ColaEnMemoria } from '../utils/cola.js';
import { correlationIdActual } from '../utils/contexto.js';
import { logger } from '../utils/logger.js';

// [AUDITORIA] lo minimo que hay que pasar para registrar algo; lo demas tiene valor por defecto
export type DatosAuditoria = Pick<NuevoRegistroAuditoria, 'accion' | 'actor'> & Partial<NuevoRegistroAuditoria>;

export class AuditoriaService {
  constructor(
    private readonly repo: AuditoriaRepo,
    private readonly cola: ColaEnMemoria,
  ) {}

  // ---------------------------------------------------------------------
  // [AUDITORIA] [COLA ASINCRONA] se encola y la peticion responde sin esperar.
  // El correlationId se toma AHORA (despues ya no estamos dentro de la peticion).
  // ---------------------------------------------------------------------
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

  listar(filtro: FiltroAuditoria): Promise<RegistroAuditoria[]> {
    return this.repo.listar(filtro);
  }

  // [AUDITORIA] recorre la cadena completa y dice si alguien altero un registro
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
