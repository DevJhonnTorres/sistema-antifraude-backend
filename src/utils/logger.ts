// =====================================================================
// [LOGS] Logger estructurado en JSON (una linea por evento)
// Cada linea incluye el correlationId de la peticion actual, asi se puede
// seguir una peticion completa con: grep <correlation-id>
// =====================================================================
import { correlationIdActual } from './contexto.js';

type Nivel = 'debug' | 'info' | 'warn' | 'error';

const PESO: Record<Nivel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

// [LOGS] se lee directo de process.env para no depender de config/env (evita import circular)
const nivelMinimo = (): Nivel => {
  const nivel = process.env.LOG_LEVEL;
  if (process.env.NODE_ENV === 'test' && !nivel) return 'error';
  return nivel === 'debug' || nivel === 'info' || nivel === 'warn' || nivel === 'error' ? nivel : 'info';
};

const escribir = (nivel: Nivel, mensaje: string, extra: Record<string, unknown> = {}): void => {
  if (PESO[nivel] < PESO[nivelMinimo()]) return;
  const linea = JSON.stringify({
    fecha: new Date().toISOString(),
    nivel,
    mensaje,
    correlationId: correlationIdActual(),
    ...extra,
  });
  if (nivel === 'error' || nivel === 'warn') process.stderr.write(`${linea}\n`);
  else process.stdout.write(`${linea}\n`);
};

export const logger = {
  debug: (mensaje: string, extra?: Record<string, unknown>): void => escribir('debug', mensaje, extra),
  info: (mensaje: string, extra?: Record<string, unknown>): void => escribir('info', mensaje, extra),
  warn: (mensaje: string, extra?: Record<string, unknown>): void => escribir('warn', mensaje, extra),
  error: (mensaje: string, extra?: Record<string, unknown>): void => escribir('error', mensaje, extra),
};
