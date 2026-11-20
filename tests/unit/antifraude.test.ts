// =====================================================================
// [PRUEBAS] [ANTI-FRAUDE] [VALIDACION] Reglas puras de votos y puntaje de riesgo
//
// QUE HACE: comprueba, sin base de datos, las dos reglas de domain/antifraude.ts:
//   validarRespuestas (el voto trae cada pregunta una vez y con opcion valida)
//   y evaluarRiesgo (puntaje 0 a 100 segun senales de bot y rafagas de red).
// COMO FUNCIONA:
//   1) Cada test llama a la funcion con datos de ejemplo.
//   2) Compara el resultado con `assert` (modulo node:assert/strict).
//   3) Corre con el ejecutor nativo de Node (node:test) + tsx; no usa PostgreSQL.
// COMO CORRERLO:
//   - Todas las unitarias:  npm run test:unit
//   - Solo este archivo:    node --import tsx --test tests/unit/antifraude.test.ts
// SI QUIERES CAMBIAR ALGO:
//   - Si cambias los puntos de una senal en domain/antifraude.ts:evaluarRiesgo
//     -> ajusta aqui los valores esperados (ej. `puntaje >= 60`, `puntaje: 100`).
//   - Si agregas una senal nueva (ej. 'sin_idioma') -> agrega un test aqui que
//     verifique su motivo en `r.motivos`.
//   - Si cambias el texto de un rechazo de validarRespuestas -> actualiza las
//     expresiones regulares de `assert.match` (ej. /Falta responder/).
// =====================================================================
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { evaluarRiesgo, validarRespuestas } from '../../src/domain/antifraude.js';

// [PRUEBAS] datos de ejemplo: una encuesta de 2 preguntas con 2 opciones cada una
const preguntas = [
  { id: 'p1', texto: 'Color', opciones: ['Rojo', 'Azul'] },
  { id: 'p2', texto: 'Animal', opciones: ['Gato', 'Perro'] },
];

// [VALIDACION] bloque: garantiza que un voto solo se acepta si responde TODAS las preguntas, una vez cada una, con opciones que existen.
// Si falla: revisa domain/antifraude.ts:validarRespuestas (la usa VotosService.votar y devuelve 400 RESPUESTAS_INVALIDAS).
describe('[VALIDACION] validarRespuestas', () => {
  // camino feliz: devuelve null (sin motivo de rechazo)
  test('acepta un voto completo con opciones validas', () => {
    assert.equal(
      validarRespuestas(preguntas, [
        { pregunta_id: 'p1', opcion: 'Rojo' },
        { pregunta_id: 'p2', opcion: 'Perro' },
      ]),
      null,
    );
  });

  // una pregunta sin responder => 'Falta responder: ...'
  test('rechaza si falta una pregunta', () => {
    assert.match(validarRespuestas(preguntas, [{ pregunta_id: 'p1', opcion: 'Rojo' }]) ?? '', /Falta responder/);
  });

  // opcion inventada (no esta en la lista de la pregunta) => 'Opcion no valida en: ...'
  test('rechaza una opcion que no existe', () => {
    const r = validarRespuestas(preguntas, [
      { pregunta_id: 'p1', opcion: 'Verde' },
      { pregunta_id: 'p2', opcion: 'Gato' },
    ]);
    assert.match(r ?? '', /Opcion no valida/);
  });

  // la misma pregunta dos veces => 'Hay preguntas repetidas en el voto'
  test('rechaza preguntas repetidas (intento de doble voto en una pregunta)', () => {
    const r = validarRespuestas(preguntas, [
      { pregunta_id: 'p1', opcion: 'Rojo' },
      { pregunta_id: 'p1', opcion: 'Azul' },
    ]);
    assert.match(r ?? '', /repetidas/);
  });

  // respuesta a una pregunta que no es de esta encuesta => 'El voto incluye preguntas que no son de esta encuesta'
  test('rechaza preguntas ajenas a la encuesta', () => {
    const r = validarRespuestas(preguntas, [
      { pregunta_id: 'p1', opcion: 'Rojo' },
      { pregunta_id: 'p2', opcion: 'Gato' },
      { pregunta_id: 'otra', opcion: 'Si' },
    ]);
    assert.match(r ?? '', /no son de esta encuesta/);
  });
});

// [ANTI-FRAUDE] bloque: garantiza que el puntaje de riesgo sube con senales de bot y rafagas, y nunca pasa de 100.
// Si falla: revisa domain/antifraude.ts:evaluarRiesgo. El umbral que rechaza (UMBRAL_RIESGO, 60) se aplica en VotosService.solicitarToken.
describe('[ANTI-FRAUDE] evaluarRiesgo', () => {
  // [HUELLA DIGITAL] senales de un navegador normal y un user-agent real de Safari
  const normal = { canvas: true, webgl: true, webdriver: false };
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15';

  // sin senales sospechosas el puntaje es exactamente 0 y no hay motivos
  test('navegador normal => riesgo 0', () => {
    assert.deepEqual(evaluarRiesgo({ senales: normal, userAgent: ua, votosRecientesDesdeRed: 0, maxVotosPorRed: 30 }), {
      puntaje: 0,
      motivos: [],
    });
  });

  // navigator.webdriver = true suma 60 puntos => alcanza el umbral por defecto (60) y el voto se rechaza
  test('navegador automatizado (webdriver) => supera el umbral de 60', () => {
    const r = evaluarRiesgo({
      senales: { ...normal, webdriver: true },
      userAgent: ua,
      votosRecientesDesdeRed: 0,
      maxVotosPorRed: 30,
    });
    assert.ok(r.puntaje >= 60);
    assert.ok(r.motivos.includes('navegador_automatizado'));
  });

  // un user-agent de herramienta (curl, wget, puppeteer...) se marca 'user_agent_automatizado'
  test('user-agent de herramienta (curl) => sospechoso', () => {
    const r = evaluarRiesgo({
      senales: normal,
      userAgent: 'curl/8.4.0',
      votosRecientesDesdeRed: 0,
      maxVotosPorRed: 30,
    });
    assert.ok(r.motivos.includes('user_agent_automatizado'));
  });

  // todas las senales malas juntas se acotan a 100, y llegar al maximo de votos por red suma 'rafaga_desde_misma_red'
  test('rafaga desde la misma red suma puntos y el maximo es 100', () => {
    const r = evaluarRiesgo({
      senales: { canvas: false, webgl: false, webdriver: true },
      userAgent: '',
      votosRecientesDesdeRed: 99,
      maxVotosPorRed: 30,
    });
    assert.equal(r.puntaje, 100);
    assert.ok(r.motivos.includes('rafaga_desde_misma_red'));
  });
});
