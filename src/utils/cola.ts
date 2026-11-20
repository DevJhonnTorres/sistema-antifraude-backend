// =====================================================================
// [COLA ASINCRONA] Cola de tareas en memoria con reintentos exponenciales
// Se usa para escribir la auditoria sin hacer esperar al usuario y para
// la limpieza periodica de tokens/sesiones vencidas.
// concurrencia = 1 => las tareas corren en orden (importante para la cadena
// de hashes de la auditoria).
// LIMITACION: al ser en memoria, si el proceso se apaga de golpe se pierden
// las tareas pendientes (con Redis se podria persistir).
//
// QUE HACE: ejecuta tareas asincronas en segundo plano, de una en una (o las
// que permita `concurrencia`), reintentando si fallan.
// COMO FUNCIONA:
//   1) `encolar(nombre, fn)` agrega la tarea al arreglo `pendientes` y llama a `procesar`.
//   2) `procesar` arranca tareas mientras haya cupo (`enEjecucion < concurrencia`).
//   3) `correr` ejecuta la tarea; si falla y quedan reintentos, la vuelve a
//      poner AL FRENTE de la cola tras esperar esperaBaseMs * 2^intento
//      (200 ms, 400 ms, 800 ms...), manteniendo el orden.
//   4) Agotados los reintentos se registra el error y la tarea se descarta.
//   5) `drenar()` devuelve una promesa que se cumple cuando la cola queda vacia.
// QUIEN LO USA: src/contenedor.ts crea `colaAuditoria` y `colaMantenimiento`;
//   services/auditoria.service.ts encola los registros de auditoria; server.ts
//   y database/migrar.ts llaman a `drenar()` al apagar/terminar; las pruebas tambien.
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar los reintentos o la espera de una cola -> los parametros
//     `new ColaEnMemoria({ concurrencia, reintentos, esperaBaseMs })` en
//     src/contenedor.ts (no aqui). Los valores por defecto estan en el
//     constructor de este archivo.
//   - Para agregar una cola nueva (ej. enviar correos) -> en src/contenedor.ts
//     crea `export const colaCorreos = new ColaEnMemoria(...)` y encola con
//     `colaCorreos.encolar('nombre', async () => {...})`.
//   - Para cambiar cada cuanto se limpian tokens/sesiones -> el
//     `setInterval(programarLimpieza, 15 * 60 * 1000)` en src/server.ts.
//   - Para NO perder tareas al apagar -> reemplaza esta clase por una cola
//     persistente (Redis/BullMQ) manteniendo `encolar` y `drenar`.
//   - ADVERTENCIA: subir `concurrencia` de colaAuditoria rompe el orden de la
//     cadena de hashes de la auditoria.
// =====================================================================
import { logger } from './logger.js';

/** [COLA ASINCRONA] OpcionesCola: concurrencia (default 1), reintentos (default 3) y esperaBaseMs (default 200). */
export interface OpcionesCola {
  concurrencia?: number;
  reintentos?: number;
  esperaBaseMs?: number;
}

/** [COLA ASINCRONA] Tarea: unidad de trabajo con nombre (para los logs) y numero de intento actual. */
interface Tarea {
  nombre: string;
  ejecutar: () => Promise<void>;
  intento: number;
}

/**
 * [COLA ASINCRONA] ColaEnMemoria: cola FIFO en memoria con reintentos exponenciales.
 * COMO FUNCIONA: ver el encabezado del archivo. Cada instancia es independiente (auditoria y mantenimiento tienen la suya).
 */
export class ColaEnMemoria {
  private readonly pendientes: Tarea[] = [];
  private enEjecucion = 0;
  private readonly esperandoVacio: (() => void)[] = [];
  private readonly concurrencia: number;
  private readonly reintentos: number;
  private readonly esperaBaseMs: number;

  constructor({ concurrencia = 1, reintentos = 3, esperaBaseMs = 200 }: OpcionesCola = {}) {
    this.concurrencia = concurrencia;
    this.reintentos = reintentos;
    this.esperaBaseMs = esperaBaseMs;
  }

  /**
   * [COLA ASINCRONA] encolar: agrega una tarea y la dispara si hay cupo.
   * RECIBE: nombre (aparece en los logs), ejecutar (funcion async). DEVUELVE: nada (no espera el resultado).
   * Si la tarea falla definitivamente solo se registra en el log; no se avisa al que la encolo.
   */
  // [COLA ASINCRONA] agrega una tarea; no bloquea al que la encola
  encolar(nombre: string, ejecutar: () => Promise<void>): void {
    this.pendientes.push({ nombre, ejecutar, intento: 0 });
    this.procesar();
  }

  /** [COLA ASINCRONA] tamanio: tareas pendientes + en ejecucion (incluye las que esperan un reintento). */
  get tamanio(): number {
    return this.pendientes.length + this.enEjecucion;
  }

  /**
   * [COLA ASINCRONA] drenar: espera a que no quede nada pendiente.
   * DEVUELVE: promesa que se cumple cuando tamanio llega a 0. Usado en apagado ordenado (server.ts), migrar.ts y pruebas.
   */
  // [COLA ASINCRONA] espera a que no quede nada pendiente (pruebas y apagado ordenado)
  drenar(): Promise<void> {
    if (this.tamanio === 0) return Promise.resolve();
    return new Promise((resolve) => this.esperandoVacio.push(resolve));
  }

  /**
   * [COLA ASINCRONA] procesar: saca tareas de `pendientes` mientras haya cupo de concurrencia
   * y, si la cola quedo vacia, avisa a quienes esperan en `drenar()`.
   */
  private procesar(): void {
    while (this.enEjecucion < this.concurrencia && this.pendientes.length > 0) {
      const tarea = this.pendientes.shift();
      if (!tarea) break;
      this.enEjecucion += 1;
      void this.correr(tarea);
    }
    if (this.tamanio === 0) this.esperandoVacio.splice(0).forEach((resolve) => resolve());
  }

  /**
   * [COLA ASINCRONA] correr: ejecuta UNA tarea con su politica de reintentos.
   * COMO FUNCIONA: 1) await tarea 2) si falla y intento < reintentos: espera esperaBaseMs * 2^intento y la reencola al frente
   *   3) si agoto reintentos: log de error y se descarta 4) finally: libera el cupo y procesa la siguiente.
   * SI QUIERES CAMBIAR: la formula de espera -> `const espera = ...` abajo.
   */
  private async correr(tarea: Tarea): Promise<void> {
    try {
      await tarea.ejecutar();
    } catch (err) {
      const mensaje = err instanceof Error ? err.message : String(err);
      if (tarea.intento < this.reintentos) {
        // [COLA ASINCRONA] reintento con espera exponencial: 200ms, 400ms, 800ms...
        const espera = this.esperaBaseMs * 2 ** tarea.intento;
        logger.warn('[COLA ASINCRONA] tarea fallida, se reintentara', {
          tarea: tarea.nombre,
          intento: tarea.intento + 1,
          espera,
          error: mensaje,
        });
        this.enEjecucion += 1; // la tarea sigue "viva" mientras espera el reintento
        setTimeout(() => {
          this.enEjecucion -= 1;
          // [COLA ASINCRONA] unshift (al frente) para conservar el orden: importante en la cadena de auditoria
          this.pendientes.unshift({ ...tarea, intento: tarea.intento + 1 });
          this.procesar();
        }, espera).unref();
      } else {
        logger.error('[COLA ASINCRONA] tarea descartada tras agotar reintentos', {
          tarea: tarea.nombre,
          error: mensaje,
        });
      }
    } finally {
      this.enEjecucion -= 1;
      this.procesar();
    }
  }
}
