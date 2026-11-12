// =====================================================================
// [SEGURIDAD] Funciones de hash y tokens aleatorios
// =====================================================================
import { createHash, randomBytes } from 'node:crypto';
import { env } from '../config/env.js';

// [SEGURIDAD] SHA-256 en hexadecimal
export const sha256 = (texto: string): string => createHash('sha256').update(texto).digest('hex');

// [SEGURIDAD] hash con sal: la IP y la huella nunca se guardan en claro
export const hashConSal = (valor: string): string => sha256(`${env.HASH_SALT}:${valor}`);

export const hashIp = (ip: string): string => hashConSal(`ip:${ip}`);

// [HUELLA DIGITAL] la huella del navegador se guarda con sal, ligada a su uso
export const hashHuella = (huella: string): string => hashConSal(`huella:${huella}`);

// [TOKEN DE VOTO] [TOKEN REFRESCO] token criptografico aleatorio (base64url, 256 bits por defecto)
export const tokenAleatorio = (bytes = 32): string => randomBytes(bytes).toString('base64url');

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
