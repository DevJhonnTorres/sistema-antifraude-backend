// =====================================================================
// [CORRELATION ID] Contexto por peticion (AsyncLocalStorage)
// Permite que el logger y la auditoria sepan el x-correlation-id de la
// peticion actual sin pasarlo como parametro por todas las capas.
//
// QUE HACE: guarda datos "de la peticion actual" accesibles desde cualquier
// funcion llamada durante esa peticion (como una variable global por peticion).
// COMO FUNCIONA:
//   1) middlewares/correlationId.ts ejecuta `almacenContexto.run({ correlationId }, ...)`.
//   2) Todo lo que corre dentro (controladores, servicios, logger) comparte ese contexto.
//   3) `correlationIdActual()` lo lee; fuera de una peticion devuelve null.
// QUIEN LO USA: utils/logger.ts (lo agrega a cada linea de log),
//   services/auditoria.service.ts (lo guarda en cada registro) y middlewares/correlationId.ts (lo crea).
// SI QUIERES CAMBIAR ALGO:
//   - Para propagar otro dato por peticion (ej. el id del usuario) -> agrega
//     el campo a `ContextoPeticion`, pasalo en el `run(...)` de
//     middlewares/correlationId.ts y crea una funcion lectora como `correlationIdActual`.
//   - Para que el logger imprima ese dato -> agregalo al objeto de `escribir` en utils/logger.ts.
// =====================================================================
import { AsyncLocalStorage } from 'node:async_hooks';

/** [CORRELATION ID] ContextoPeticion: datos que viajan implicitamente con la peticion actual. */
export interface ContextoPeticion {
  correlationId: string;
}

/** [CORRELATION ID] almacenContexto: el AsyncLocalStorage; solo `correlationId.ts` debe llamar a `.run(...)`. */
export const almacenContexto = new AsyncLocalStorage<ContextoPeticion>();

/**
 * [CORRELATION ID] correlationIdActual: id de la peticion en curso.
 * DEVUELVE: el correlationId, o null si se llama fuera de una peticion (ej: scripts, tareas de la cola de mantenimiento).
 */
export const correlationIdActual = (): string | null => almacenContexto.getStore()?.correlationId ?? null;
