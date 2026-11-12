// [PRUEBAS] [ANTI-FRAUDE] reglas puras de votos y puntaje de riesgo
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { evaluarRiesgo, validarRespuestas } from '../../src/domain/antifraude.js';

const preguntas = [
  { id: 'p1', texto: 'Color', opciones: ['Rojo', 'Azul'] },
  { id: 'p2', texto: 'Animal', opciones: ['Gato', 'Perro'] },
];

describe('[VALIDACION] validarRespuestas', () => {
  test('acepta un voto completo con opciones validas', () => {
    assert.equal(
      validarRespuestas(preguntas, [
        { pregunta_id: 'p1', opcion: 'Rojo' },
        { pregunta_id: 'p2', opcion: 'Perro' },
      ]),
      null,
    );
  });

  test('rechaza si falta una pregunta', () => {
    assert.match(validarRespuestas(preguntas, [{ pregunta_id: 'p1', opcion: 'Rojo' }]) ?? '', /Falta responder/);
  });

  test('rechaza una opcion que no existe', () => {
    const r = validarRespuestas(preguntas, [
      { pregunta_id: 'p1', opcion: 'Verde' },
      { pregunta_id: 'p2', opcion: 'Gato' },
    ]);
    assert.match(r ?? '', /Opcion no valida/);
  });

  test('rechaza preguntas repetidas (intento de doble voto en una pregunta)', () => {
    const r = validarRespuestas(preguntas, [
      { pregunta_id: 'p1', opcion: 'Rojo' },
      { pregunta_id: 'p1', opcion: 'Azul' },
    ]);
    assert.match(r ?? '', /repetidas/);
  });

  test('rechaza preguntas ajenas a la encuesta', () => {
    const r = validarRespuestas(preguntas, [
      { pregunta_id: 'p1', opcion: 'Rojo' },
      { pregunta_id: 'p2', opcion: 'Gato' },
      { pregunta_id: 'otra', opcion: 'Si' },
    ]);
    assert.match(r ?? '', /no son de esta encuesta/);
  });
});

describe('[ANTI-FRAUDE] evaluarRiesgo', () => {
  const normal = { canvas: true, webgl: true, webdriver: false };
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15';

  test('navegador normal => riesgo 0', () => {
    assert.deepEqual(evaluarRiesgo({ senales: normal, userAgent: ua, votosRecientesDesdeRed: 0, maxVotosPorRed: 30 }), {
      puntaje: 0,
      motivos: [],
    });
  });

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

  test('user-agent de herramienta (curl) => sospechoso', () => {
    const r = evaluarRiesgo({
      senales: normal,
      userAgent: 'curl/8.4.0',
      votosRecientesDesdeRed: 0,
      maxVotosPorRed: 30,
    });
    assert.ok(r.motivos.includes('user_agent_automatizado'));
  });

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
