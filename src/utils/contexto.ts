// =====================================================================
// [CORRELATION ID] Contexto por peticion (AsyncLocalStorage)
// Permite que el logger y la auditoria sepan el x-correlation-id de la
// peticion actual sin pasarlo como parametro por todas las capas.
// =====================================================================
import { AsyncLocalStorage } from 'node:async_hooks';

export interface ContextoPeticion {
  correlationId: string;
}

export const almacenContexto = new AsyncLocalStorage<ContextoPeticion>();

export const correlationIdActual = (): string | null => almacenContexto.getStore()?.correlationId ?? null;
