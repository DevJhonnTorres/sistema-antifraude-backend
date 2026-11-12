// =====================================================================
// [COLA ASINCRONA] Cola de tareas en memoria con reintentos exponenciales
// Se usa para escribir la auditoria sin hacer esperar al usuario y para
// la limpieza periodica de tokens/sesiones vencidas.
// concurrencia = 1 => las tareas corren en orden (importante para la cadena
// de hashes de la auditoria).
// LIMITACION: al ser en memoria, si el proceso se apaga de golpe se pierden
// las tareas pendientes (con Redis se podria persistir).
// =====================================================================
import { logger } from './logger.js';

export interface OpcionesCola {
  concurrencia?: number;
  reintentos?: number;
  esperaBaseMs?: number;
}

interface Tarea {
  nombre: string;
  ejecutar: () => Promise<void>;
  intento: number;
}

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

  // [COLA ASINCRONA] agrega una tarea; no bloquea al que la encola
  encolar(nombre: string, ejecutar: () => Promise<void>): void {
    this.pendientes.push({ nombre, ejecutar, intento: 0 });
    this.procesar();
  }

  get tamanio(): number {
    return this.pendientes.length + this.enEjecucion;
  }

  // [COLA ASINCRONA] espera a que no quede nada pendiente (pruebas y apagado ordenado)
  drenar(): Promise<void> {
    if (this.tamanio === 0) return Promise.resolve();
    return new Promise((resolve) => this.esperandoVacio.push(resolve));
  }

  private procesar(): void {
    while (this.enEjecucion < this.concurrencia && this.pendientes.length > 0) {
      const tarea = this.pendientes.shift();
      if (!tarea) break;
      this.enEjecucion += 1;
      void this.correr(tarea);
    }
    if (this.tamanio === 0) this.esperandoVacio.splice(0).forEach((resolve) => resolve());
  }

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
