import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import request from 'supertest';
import { app } from '../src/app.js';
import { limpiarCache } from '../src/services/personajes.service.js';

describe('API', () => {
  afterEach(() => {
    mock.restoreAll();
    limpiarCache();
  });

  test('GET /api/health', async () => {
    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
  });

  test('GET /api/cartas devuelve las 20 cartas', async () => {
    const res = await request(app).get('/api/cartas');
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 20);
    assert.ok(res.body[0].nombre);
  });

  test('GET /api/cartas filtra por rareza', async () => {
    const res = await request(app).get('/api/cartas?rareza=epica');
    assert.ok(res.body.length > 0);
    assert.ok(res.body.every((c) => c.rareza === 'Epica'));
  });

  test('GET /api/cartas/:id', async () => {
    assert.equal((await request(app).get('/api/cartas/1')).body.nombre, 'Caballero');
    assert.equal((await request(app).get('/api/cartas/999')).status, 404);
  });

  test('GET /api/perfil', async () => {
    const res = await request(app).get('/api/perfil');
    assert.equal(res.status, 200);
    assert.equal(res.body.foto, '/img/juan-vallejo.jpg');
    assert.equal(res.body.experiencia.length, 3);
  });

  test('GET /api/personajes usa la API externa y la cachea', async () => {
    const personajes = [
      { name: 'Harry Potter', image: 'harry.jpg' },
      { name: 'Sin foto', image: '' },
    ];
    const fetchMock = mock.method(globalThis, 'fetch', async () => Response.json(personajes));

    const todos = await request(app).get('/api/personajes');
    assert.equal(todos.body.length, 2);

    const conImagen = await request(app).get('/api/personajes?conImagen=true');
    assert.deepEqual(conImagen.body.map((p) => p.name), ['Harry Potter']);

    assert.equal(fetchMock.mock.callCount(), 1);
  });

  test('GET /api/personajes responde 502 si la API externa falla', async () => {
    mock.method(globalThis, 'fetch', async () => new Response('', { status: 500 }));
    const res = await request(app).get('/api/personajes');
    assert.equal(res.status, 502);
  });

  test('ruta inexistente responde 404', async () => {
    assert.equal((await request(app).get('/api/nada')).status, 404);
  });
});
