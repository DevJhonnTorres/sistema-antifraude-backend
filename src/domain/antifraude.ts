// =====================================================================
// [ANTI-FRAUDE] [HUELLA DIGITAL] Reglas puras de validacion de votos y puntaje de riesgo
// Reglas puras (sin base de datos) para decidir si un voto
// es valido y que tan sospechoso es. Se prueban en tests/antifraude.test.ts
//
// QUE HACE: (1) comprueba que las respuestas de un voto correspondan a las
// preguntas de la encuesta y (2) calcula un puntaje de riesgo de 0 a 100
// sumando puntos por cada senal sospechosa del cliente.
// COMO FUNCIONA:
//   1) `validarRespuestas` exige UNA respuesta por pregunta, con una opcion
//      que exista; devuelve el motivo del rechazo o null.
//   2) `evaluarRiesgo` suma puntos por: navegador automatizado, sin canvas,
//      sin WebGL, sin user-agent, user-agent de bot y rafaga desde la misma red.
//   3) Quien llama compara el puntaje con UMBRAL_RIESGO (config/env.ts).
// QUIEN LO USA: src/services/votos.service.ts (emitir token y votar). Los datos
//   `senales` llegan del frontend (validadas en schemas/index.ts `solicitarTokenSchema`);
//   `votosRecientesDesdeRed` sale de VotosRepo.contarRecientesPorRed.
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar los puntos de una senal -> edita el numero en la llamada
//     `sumar(...)` correspondiente dentro de `evaluarRiesgo` Y ajusta los
//     casos de tests/unit/antifraude.test.ts.
//   - Para cambiar a partir de que puntaje se rechaza -> NO es aqui: ajusta
//     UMBRAL_RIESGO (1-100) en .env / config/env.ts.
//   - Para agregar una senal nueva (ej: idioma vacio) -> agregala a
//     `SenalesCliente`, a `solicitarTokenSchema` en schemas/index.ts, envia el
//     dato desde el frontend (donde se calcula la huella) y suma con `sumar(...)`.
//   - Para detectar mas bots por user-agent -> agrega el nombre a la expresion
//     regular `UA_AUTOMATIZADO`.
//   - Para cambiar el maximo de votos por red -> MAX_VOTOS_POR_RED_HORA
//     (.env / config/env.ts); aqui solo se compara.
// =====================================================================
import type { Pregunta } from './tipos.js';

// ---------------------------------------------------------------------
// [VALIDACION] [ANTI-FRAUDE] Cada pregunta se responde UNA vez con una opcion valida.
// Devuelve null si esta bien, o el motivo del rechazo.
// ---------------------------------------------------------------------
/**
 * [VALIDACION] validarRespuestas: verifica que el voto responda cada pregunta una vez y con una opcion valida.
 * COMO FUNCIONA: 1) detecta preguntas repetidas 2) por cada pregunta exige respuesta y que la opcion exista
 *   3) verifica que no sobren respuestas de otra encuesta.
 * RECIBE: preguntas de la encuesta, respuestas del votante. DEVUELVE: null si es valido, o el texto del motivo
 *   (el servicio lo convierte en error 400 RESPUESTAS_INVALIDAS).
 * SI QUIERES CAMBIAR: los mensajes -> aqui; el limite de respuestas (max 50) -> `votarSchema` en schemas/index.ts.
 */
export const validarRespuestas = (
  preguntas: readonly Pick<Pregunta, 'id' | 'texto' | 'opciones'>[],
  respuestas: readonly { pregunta_id: string; opcion: string }[],
): string | null => {
  // [VALIDACION] un Map por pregunta_id; si el tamanio difiere, habia ids repetidos
  const porPregunta = new Map(respuestas.map((r) => [r.pregunta_id, r.opcion]));
  if (porPregunta.size !== respuestas.length) return 'Hay preguntas repetidas en el voto';

  for (const pregunta of preguntas) {
    const opcion = porPregunta.get(pregunta.id);
    if (opcion === undefined) return `Falta responder: ${pregunta.texto}`;
    if (!pregunta.opciones.includes(opcion)) return `Opcion no valida en: ${pregunta.texto}`;
  }

  if (respuestas.length !== preguntas.length) return 'El voto incluye preguntas que no son de esta encuesta';
  return null;
};

/**
 * [HUELLA DIGITAL] SenalesCliente: senales que el navegador reporta junto con la huella.
 * Se validan en `solicitarTokenSchema` (schemas/index.ts); para agregar una senal toca ambos archivos y el frontend.
 */
// [HUELLA DIGITAL] senales que el navegador reporta junto con la huella
export interface SenalesCliente {
  canvas: boolean; // se pudo dibujar en <canvas>
  webgl: boolean; // hay WebGL (los bots headless suelen no tenerlo)
  webdriver: boolean; // navigator.webdriver = true => navegador automatizado
  zonaHoraria?: string | undefined;
}

/** [ANTI-FRAUDE] EntradaRiesgo: todos los datos que necesita `evaluarRiesgo` (senales, user-agent y conteo de la red). */
export interface EntradaRiesgo {
  senales: SenalesCliente;
  userAgent: string;
  votosRecientesDesdeRed: number;
  maxVotosPorRed: number;
}

/** [ANTI-FRAUDE] EvaluacionRiesgo: resultado; `motivos` son codigos que se guardan en auditoria (ej: 'sin_webgl'). */
export interface EvaluacionRiesgo {
  puntaje: number; // 0 a 100
  motivos: string[];
}

/**
 * [ANTI-FRAUDE] UA_AUTOMATIZADO: expresion regular de user-agents de herramientas automaticas.
 * SI QUIERES CAMBIAR: agrega o quita nombres separados por `|` (es insensible a mayusculas).
 */
const UA_AUTOMATIZADO = /headless|phantomjs|puppeteer|playwright|selenium|curl|wget|python-requests|httpclient/i;

// ---------------------------------------------------------------------
// [ANTI-FRAUDE] Puntaje de riesgo: suma puntos por cada senal sospechosa.
// Si supera el umbral (UMBRAL_RIESGO, 60 por defecto) el voto se rechaza.
// ---------------------------------------------------------------------
/**
 * [ANTI-FRAUDE] evaluarRiesgo: calcula el puntaje de riesgo (0-100) y los motivos.
 * COMO FUNCIONA: 1) arranca en 0 2) `sumar(puntos, motivo)` por cada senal sospechosa 3) tope en 100.
 *   Puntos actuales: webdriver 60, sin canvas 20, sin WebGL 20, sin user-agent 30,
 *   user-agent de bot 60, rafaga desde la misma red 50.
 * RECIBE: EntradaRiesgo. DEVUELVE: EvaluacionRiesgo { puntaje, motivos }.
 * SI QUIERES CAMBIAR: los puntos -> los numeros de `sumar(...)` abajo (y tests/unit/antifraude.test.ts);
 *   el umbral de rechazo -> UMBRAL_RIESGO en config/env.ts / .env.
 */
export const evaluarRiesgo = ({
  senales,
  userAgent,
  votosRecientesDesdeRed,
  maxVotosPorRed,
}: EntradaRiesgo): EvaluacionRiesgo => {
  const motivos: string[] = [];
  let puntaje = 0;
  const sumar = (puntos: number, motivo: string): void => {
    puntaje += puntos;
    motivos.push(motivo);
  };

  // [ANTI-FRAUDE] cada linea es una regla independiente; las senales se acumulan
  if (senales.webdriver) sumar(60, 'navegador_automatizado');
  if (!senales.canvas) sumar(20, 'sin_canvas');
  if (!senales.webgl) sumar(20, 'sin_webgl');
  if (!userAgent.trim()) sumar(30, 'sin_user_agent');
  else if (UA_AUTOMATIZADO.test(userAgent)) sumar(60, 'user_agent_automatizado');
  if (votosRecientesDesdeRed >= maxVotosPorRed) sumar(50, 'rafaga_desde_misma_red');

  return { puntaje: Math.min(puntaje, 100), motivos };
};
