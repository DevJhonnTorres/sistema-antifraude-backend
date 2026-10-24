import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { validarRespuestas } from '../src/services/votos.service.js';

const preguntas = [
  { id: 'p1', texto: 'Color', opciones: ['Rojo', 'Azul'] },
  { id: 'p2', texto: 'Animal', opciones: ['Gato', 'Perro'] },
];

describe('reglas anti-fraude de votos', () => {
  test('acepta un voto que responde todas las preguntas con opciones validas', () => {
    const respuestas = [
      { pregunta_id: 'p1', opcion: 'Rojo' },
      { pregunta_id: 'p2', opcion: 'Perro' },
    ];
    assert.equal(validarRespuestas(preguntas, respuestas), null);
  });

  test('rechaza si falta responder una pregunta', () => {
    const respuestas = [{ pregunta_id: 'p1', opcion: 'Rojo' }];
    assert.match(validarRespuestas(preguntas, respuestas), /Falta responder/);
  });

  test('rechaza una opcion que no existe en la pregunta', () => {
    const respuestas = [
      { pregunta_id: 'p1', opcion: 'Verde' },
      { pregunta_id: 'p2', opcion: 'Gato' },
    ];
    assert.match(validarRespuestas(preguntas, respuestas), /Opcion no valida/);
  });

  test('rechaza preguntas repetidas', () => {
    const respuestas = [
      { pregunta_id: 'p1', opcion: 'Rojo' },
      { pregunta_id: 'p1', opcion: 'Azul' },
    ];
    assert.match(validarRespuestas(preguntas, respuestas), /repetidas/);
  });

  test('rechaza respuestas de preguntas que no son de la encuesta', () => {
    const respuestas = [
      { pregunta_id: 'p1', opcion: 'Rojo' },
      { pregunta_id: 'p2', opcion: 'Gato' },
      { pregunta_id: 'otra', opcion: 'Si' },
    ];
    assert.match(validarRespuestas(preguntas, respuestas), /no son de esta encuesta/);
  });

  test('rechaza si el voto no trae lista de respuestas', () => {
    assert.equal(validarRespuestas(preguntas, undefined), 'Faltan las respuestas');
  });
});
