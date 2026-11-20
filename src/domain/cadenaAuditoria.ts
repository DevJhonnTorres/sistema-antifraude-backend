// =====================================================================
// [AUDITORIA] [SEGURIDAD] Cadena de hashes (como un mini blockchain)
// Cada registro guarda el hash del anterior. Para "maquillar" una fila
// habria que recalcular TODA la cadena desde ahi, y la verificacion lo detecta.
//
// QUE HACE: calcula el hash SHA-256 de cada registro de auditoria encadenado
// con el anterior, y verifica que una lista de registros no fue alterada.
// COMO FUNCIONA:
//   1) `calcularHashAuditoria` = sha256(JSON canonico de {hashAnterior, fecha,
//      accion, entidad, actor, ... , detalle}).
//   2) El primer registro usa `HASH_GENESIS` (64 ceros) como hash anterior.
//   3) `verificarLote` recorre los registros: comprueba que `hash_anterior`
//      coincida con el hash del registro previo y que recalcular el hash
//      de cada fila de el mismo valor guardado.
// QUIEN LO USA: src/repositories/auditoria.repository.ts (insertarEncadenado
//   calcula el hash al insertar), src/services/auditoria.service.ts (verificar
//   la cadena por lotes, endpoint GET /api/admin/auditoria/verificar).
//   La tabla `auditoria` esta documentada en src/database/migrar.ts.
// SI QUIERES CAMBIAR ALGO:
//   - Para incluir un campo nuevo en el hash -> agregalo a `DatosHash` /
//     `NuevoRegistroAuditoria` (domain/tipos.ts), al objeto de
//     `calcularHashAuditoria`, al recalculo en `verificarLote`, al INSERT en
//     repositories/auditoria.repository.ts y crea una migracion
//     migrations/00N_*.sql con la columna. OJO: cambiar la formula invalida
//     la verificacion de los registros ya guardados.
//   - Para cambiar el algoritmo de hash -> `sha256` en utils/hash.ts (mismo
//     aviso: los registros antiguos dejarian de verificar).
//   - Para cambiar el tamanio del lote de verificacion -> edita el LIMIT 500
//     de `recorrerEnOrden` en repositories/auditoria.repository.ts.
// =====================================================================
import { jsonCanonico, sha256 } from '../utils/hash.js';
import type { NuevoRegistroAuditoria, RegistroAuditoria } from './tipos.js';

/**
 * [AUDITORIA] HASH_GENESIS: hash del "registro cero" (antes del primero); 64 ceros = largo de un SHA-256 en hex.
 * SI QUIERES CAMBIAR: no lo cambies con datos existentes: el primer registro guardado apunta a este valor.
 */
// [AUDITORIA] hash del "registro cero" (antes del primero)
export const HASH_GENESIS = '0'.repeat(64);

/** [AUDITORIA] DatosHash: campos de un registro que entran en el hash (fecha como Date, detalle ya normalizado). */
type DatosHash = Omit<NuevoRegistroAuditoria, 'detalle'> & { detalle: Record<string, unknown>; creadoEn: Date };

/**
 * [AUDITORIA] calcularHashAuditoria: hash SHA-256 de un registro encadenado con el anterior.
 * COMO FUNCIONA: 1) arma un objeto con hashAnterior + todos los campos 2) lo pasa a JSON canonico
 *   (claves ordenadas, utils/hash.ts) 3) aplica sha256.
 * RECIBE: hashAnterior, datos del registro. DEVUELVE: hash hexadecimal de 64 caracteres.
 * SI QUIERES CAMBIAR: que campos se protegen -> el objeto de abajo Y `verificarLote` (deben coincidir exactamente).
 */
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

/** [AUDITORIA] ResultadoVerificacion: respuesta que ve el auditor al verificar la cadena completa. */
export interface ResultadoVerificacion {
  integra: boolean;
  registrosRevisados: number;
  primerRegistroRoto: string | null;
  motivo: string | null;
}

/**
 * [AUDITORIA] verificarLote: revisa un lote consecutivo de registros.
 * COMO FUNCIONA: 1) `esperado` empieza en `hashPrevio` 2) por cada fila: su hash_anterior debe ser `esperado`
 *   3) recalcula su hash y debe igualar el guardado 4) el hash de la fila pasa a ser el siguiente `esperado`.
 * RECIBE: registros en orden, hashPrevio (HASH_GENESIS para el primer lote o ultimoHash del lote anterior).
 * DEVUELVE: { ok: true, ultimoHash } o { ok: false, id, motivo } con el primer registro roto.
 * SI QUIERES CAMBIAR: los mensajes de motivo -> aqui; que se compara -> `calcularHashAuditoria`.
 */
// [AUDITORIA] revisa un lote; devuelve el ultimo hash valido o el error encontrado
export const verificarLote = (
  registros: readonly RegistroAuditoria[],
  hashPrevio: string,
): { ok: true; ultimoHash: string } | { ok: false; id: string; motivo: string } => {
  let esperado = hashPrevio;
  for (const r of registros) {
    // [AUDITORIA] 1er control: el enlace con el registro anterior (detecta filas borradas o reordenadas)
    if (r.hash_anterior !== esperado)
      return { ok: false, id: r.id, motivo: 'El enlace con el registro anterior no coincide' };
    // [AUDITORIA] 2do control: recalcular el hash con el contenido actual (detecta filas editadas)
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
