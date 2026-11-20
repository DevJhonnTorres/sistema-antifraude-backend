// =====================================================================
// [SEGURIDAD] [HUELLA DIGITAL] Funciones de hash y tokens aleatorios
//
// QUE HACE: ofrece SHA-256, hashes con sal (para IP y huella del dispositivo),
// tokens aleatorios seguros y JSON canonico para la cadena de auditoria.
// COMO FUNCIONA:
//   1) `sha256` es el hash base (hexadecimal).
//   2) `hashConSal` antepone HASH_SALT (config/env.ts) antes de hashear, asi
//      nadie puede reconstruir una IP o huella con una tabla precalculada.
//   3) `hashIp` / `hashHuella` anteponen un prefijo ('ip:' / 'huella:') para
//      que el mismo texto no de el mismo hash en usos distintos.
//   4) `tokenAleatorio` usa crypto.randomBytes (base64url).
//   5) `jsonCanonico` ordena las claves para que el hash de auditoria sea estable.
// QUIEN LO USA: services/auth.service.ts (hash de refresh tokens), services/votos.service.ts
//   (IP, huella, red, token de voto), controllers/*.ts (hashIp de la peticion),
//   domain/cadenaAuditoria.ts (`sha256`, `jsonCanonico`) y database/migrar.ts (checksum).
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar la sal -> variable HASH_SALT en .env. OJO: cambiarla en una
//     base con votos invalida la deteccion de huellas repetidas (ya no
//     coinciden con las guardadas), asi que hazlo solo antes de una votacion.
//   - Para cambiar el largo de los tokens de voto/refresco -> el parametro
//     `bytes` (default 32) de `tokenAleatorio`; el esquema `votarSchema`
//     (schemas/index.ts) valida token de 43 caracteres, ajustalo si cambias el largo.
//   - Para cambiar el algoritmo de hash -> `sha256` aqui. OJO: afecta los
//     hashes ya guardados (sesiones, tokens, auditoria, checksums de migraciones).
//   - Para hashear otro dato con sal (ej: correo) -> crea una funcion como
//     `hashIp` con su propio prefijo.
// =====================================================================
import { createHash, randomBytes } from 'node:crypto';
import { env } from '../config/env.js';

/** [SEGURIDAD] sha256: SHA-256 en hexadecimal (64 caracteres). RECIBE: texto. DEVUELVE: hash hex. */
// [SEGURIDAD] SHA-256 en hexadecimal
export const sha256 = (texto: string): string => createHash('sha256').update(texto).digest('hex');

/** [SEGURIDAD] hashConSal: sha256(HASH_SALT + ':' + valor). La IP y la huella nunca se guardan en claro. */
// [SEGURIDAD] hash con sal: la IP y la huella nunca se guardan en claro
export const hashConSal = (valor: string): string => sha256(`${env.HASH_SALT}:${valor}`);

/** [SEGURIDAD] hashIp: hash con sal de una IP (prefijo 'ip:'). Se guarda en ip_hash de sesiones, tokens, votos y auditoria. */
export const hashIp = (ip: string): string => hashConSal(`ip:${ip}`);

/** [HUELLA DIGITAL] hashHuella: hash con sal de la huella del navegador (prefijo 'huella:'); sirve para el unique (encuesta_id, huella_hash). */
// [HUELLA DIGITAL] la huella del navegador se guarda con sal, ligada a su uso
export const hashHuella = (huella: string): string => hashConSal(`huella:${huella}`);

/**
 * [TOKEN DE VOTO] [TOKEN REFRESCO] tokenAleatorio: token criptografico aleatorio (base64url, 256 bits por defecto).
 * RECIBE: bytes (default 32 => 43 caracteres). DEVUELVE: texto seguro para URL/cookies.
 */
// [TOKEN DE VOTO] [TOKEN REFRESCO] token criptografico aleatorio (base64url, 256 bits por defecto)
export const tokenAleatorio = (bytes = 32): string => randomBytes(bytes).toString('base64url');

/**
 * [AUDITORIA] jsonCanonico: serializa a JSON con las claves ORDENADAS (mismas claves => mismo texto).
 * COMO FUNCIONA: 1) null/primitivos => JSON.stringify 2) Date => ISO 3) arreglos => recursivo
 *   4) objetos => claves ordenadas, ignorando las `undefined`.
 * RECIBE: cualquier valor. DEVUELVE: texto deterministico. Usado por calcularHashAuditoria.
 */
// [AUDITORIA] JSON canonico: mismas claves => mismo texto, sin importar el orden.
// Se necesita porque PostgreSQL (jsonb) puede reordenar las claves al guardar.
export const jsonCanonico = (valor: unknown): string => {
  if (valor === null || typeof valor !== 'object') return JSON.stringify(valor ?? null);
  if (valor instanceof Date) return JSON.stringify(valor.toISOString());
  if (Array.isArray(valor)) return `[${valor.map(jsonCanonico).join(',')}]`;
  const entradas = Object.entries(valor as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entradas.map(([k, v]) => `${JSON.stringify(k)}:${jsonCanonico(v)}`).join(',')}}`;
};
