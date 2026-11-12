// =====================================================================
// [ANTI-FRAUDE] Reglas puras (sin base de datos) para decidir si un voto
// es valido y que tan sospechoso es. Se prueban en tests/antifraude.test.ts
// =====================================================================
import type { Pregunta } from './tipos.js';

// ---------------------------------------------------------------------
// [VALIDACION] [ANTI-FRAUDE] Cada pregunta se responde UNA vez con una opcion valida.
// Devuelve null si esta bien, o el motivo del rechazo.
// ---------------------------------------------------------------------
export const validarRespuestas = (
  preguntas: readonly Pick<Pregunta, 'id' | 'texto' | 'opciones'>[],
  respuestas: readonly { pregunta_id: string; opcion: string }[],
): string | null => {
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

// [HUELLA DIGITAL] senales que el navegador reporta junto con la huella
export interface SenalesCliente {
  canvas: boolean; // se pudo dibujar en <canvas>
  webgl: boolean; // hay WebGL (los bots headless suelen no tenerlo)
  webdriver: boolean; // navigator.webdriver = true => navegador automatizado
  zonaHoraria?: string | undefined;
}

export interface EntradaRiesgo {
  senales: SenalesCliente;
  userAgent: string;
  votosRecientesDesdeRed: number;
  maxVotosPorRed: number;
}

export interface EvaluacionRiesgo {
  puntaje: number; // 0 a 100
  motivos: string[];
}

const UA_AUTOMATIZADO = /headless|phantomjs|puppeteer|playwright|selenium|curl|wget|python-requests|httpclient/i;

// ---------------------------------------------------------------------
// [ANTI-FRAUDE] Puntaje de riesgo: suma puntos por cada senal sospechosa.
// Si supera el umbral (UMBRAL_RIESGO, 60 por defecto) el voto se rechaza.
// ---------------------------------------------------------------------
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

  if (senales.webdriver) sumar(60, 'navegador_automatizado');
  if (!senales.canvas) sumar(20, 'sin_canvas');
  if (!senales.webgl) sumar(20, 'sin_webgl');
  if (!userAgent.trim()) sumar(30, 'sin_user_agent');
  else if (UA_AUTOMATIZADO.test(userAgent)) sumar(60, 'user_agent_automatizado');
  if (votosRecientesDesdeRed >= maxVotosPorRed) sumar(50, 'rafaga_desde_misma_red');

  return { puntaje: Math.min(puntaje, 100), motivos };
};
