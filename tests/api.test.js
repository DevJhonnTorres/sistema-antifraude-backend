import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import request from 'supertest';

// las variables se ponen antes de cargar la app, para que la config las lea
process.env.ADMIN_PASSWORD = 'clave-de-prueba';
const { app } = await import('../src/app.js');

const UUID = '3f1c2b7e-8a4d-4c1e-9b2a-1d2e3f4a5b6c';

describe('API sin base de datos', () => {
  test('GET /api/health responde ok', async () => {
    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
  });

  test('ruta inexistente responde 404', async () => {
    assert.equal((await request(app).get('/api/nada')).status, 404);
  });

  test('las rutas de admin piden token', async () => {
    const res = await request(app).get('/api/admin/encuestas');
    assert.equal(res.status, 401);
  });

  test('sin token en el header no entra a admin', async () => {
    const res = await request(app).get('/api/admin/auditoria').set('Authorization', 'Bearer ');
    assert.equal(res.status, 401);
  });

  test('clave de admin incorrecta responde 401', async () => {
    const res = await request(app).post('/api/auth/admin').send({ password: 'mal' });
    assert.equal(res.status, 401);
  });

  test('votar con un votante_id invalido responde 400', async () => {
    const res = await request(app).post(`/api/encuestas/${UUID}/votar`).send({ votante_id: 'no-es-uuid', respuestas: [] });
    assert.equal(res.status, 400);
  });

  test('el limite de peticiones corta los intentos seguidos', async () => {
    let ultimo;
    for (let i = 0; i < 21; i += 1) {
      ultimo = await request(app).post('/api/auth/admin').send({ password: 'mal' });
    }
    assert.equal(ultimo.status, 429);
  });
});
