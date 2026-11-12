// =====================================================================
// [AUDITORIA] Cadena de hashes (como un mini blockchain)
// Cada registro guarda el hash del anterior. Para "maquillar" una fila
// habria que recalcular TODA la cadena desde ahi, y la verificacion lo detecta.
// =====================================================================
import { jsonCanonico, sha256 } from '../utils/hash.js';
import type { NuevoRegistroAuditoria, RegistroAuditoria } from './tipos.js';

// [AUDITORIA] hash del "registro cero" (antes del primero)
export const HASH_GENESIS = '0'.repeat(64);

type DatosHash = Omit<NuevoRegistroAuditoria, 'detalle'> & { detalle: Record<string, unknown>; creadoEn: Date };

export const calcularHashAuditoria = (hashAnterior: string, d: DatosHash): string =>
  sha256(
    jsonCanonico({
      hashAnterior,
      creadoEn: d.creadoEn.toISOString(),
      accion: d.accion,
      entidad: d.entidad,
      entidadId: d.entidadId,
      actor: d.actor,
      actorId: d.actorId,
      ipHash: d.ipHash,
      resultado: d.resultado,
      detalle: d.detalle,
      correlationId: d.correlationId,
    }),
  );

export interface ResultadoVerificacion {
  integra: boolean;
  registrosRevisados: number;
  primerRegistroRoto: string | null;
  motivo: string | null;
}

// [AUDITORIA] revisa un lote; devuelve el ultimo hash valido o el error encontrado
export const verificarLote = (
  registros: readonly RegistroAuditoria[],
  hashPrevio: string,
): { ok: true; ultimoHash: string } | { ok: false; id: string; motivo: string } => {
  let esperado = hashPrevio;
  for (const r of registros) {
    if (r.hash_anterior !== esperado)
      return { ok: false, id: r.id, motivo: 'El enlace con el registro anterior no coincide' };
    const recalculado = calcularHashAuditoria(r.hash_anterior, {
      creadoEn: r.created_at,
      accion: r.accion,
      entidad: r.entidad,
      entidadId: r.entidad_id,
      actor: r.actor as NuevoRegistroAuditoria['actor'],
      actorId: r.actor_id,
      ipHash: r.ip_hash,
      resultado: r.resultado,
      detalle: r.detalle,
      correlationId: r.correlation_id,
    });
    if (recalculado !== r.hash) return { ok: false, id: r.id, motivo: 'El contenido del registro fue alterado' };
    esperado = r.hash;
  }
  return { ok: true, ultimoHash: esperado };
};
