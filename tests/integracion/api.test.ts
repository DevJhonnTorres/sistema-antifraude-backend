// =====================================================================
// [PRUEBAS] Integracion: API completa contra PostgreSQL real
// Cubre: doble token, rotacion y reuso, RBAC/propiedad, bloqueo optimista,
// CIDR, token de un solo uso, votos concurrentes y cadena de auditoria.
// =====================================================================
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import request from 'supertest';
import {
  app,
  CLAVE,
  colaAuditoria,
  crearAdmin,
  hayBaseDeDatos,
  nuevaHuella,
  pool,
  reiniciarBase,
  SENALES_OK,
  UA_NAVEGADOR,
} from './preparar.js';

interface RespuestaLogin {
  accessToken: string;
  cookie: string;
}

interface EncuestaApi {
  id: string;
  version: number;
  activa: boolean;
  preguntas: { id: string; opciones: string[] }[];
}

const opciones = { skip: hayBaseDeDatos ? false : 'No hay PostgreSQL de pruebas disponible' };

// [AUTENTICACION] login y extraccion de la cookie del refresh token
const login = async (email: string): Promise<RespuestaLogin> => {
  const res = await request(app).post('/api/auth/login').send({ email, password: CLAVE });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const setCookie = res.get('set-cookie')?.[0] ?? '';
  return { accessToken: (res.body as { accessToken: string }).accessToken, cookie: setCookie.split(';')[0] ?? '' };
};

const crearEncuesta = async (token: string, extra: Record<string, unknown> = {}): Promise<EncuestaApi> => {
  const res = await request(app)
    .post('/api/admin/encuestas')
    .set('Authorization', `Bearer ${token}`)
    .send({ titulo: 'Delegado 2026', nombre: 'Delegado', preguntas: [{ texto: 'Candidato', opciones: ['Ana', 'Luis'] }], ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body as EncuestaApi;
};

// [TOKEN DE VOTO] paso 1 + paso 2 del voto
const pedirToken = (encuestaId: string, huella: string, ip?: string) => {
  const r = request(app).post(`/api/encuestas/${encuestaId}/token`).set('User-Agent', UA_NAVEGADOR);
  if (ip) r.set('X-Forwarded-For', ip);
  return r.send({ huella, senales: SENALES_OK });
};
const votar = (encuesta: EncuestaApi, token: string, huella: string, opcion = 'Ana') =>
  request(app)
    .post(`/api/encuestas/${encuesta.id}/votar`)
    .set('User-Agent', UA_NAVEGADOR)
    .send({ token, huella, respuestas: [{ pregunta_id: encuesta.preguntas[0]?.id, opcion }] });

describe('[PRUEBAS] API con base de datos', opciones, () => {
  let superadmin: RespuestaLogin;
  let adminA: RespuestaLogin;
  let adminB: RespuestaLogin;
  let auditor: RespuestaLogin;

  before(async () => {
    if (!hayBaseDeDatos) return;
    await reiniciarBase();
    await crearAdmin('superadmin', 'super@test.local');
    await crearAdmin('admin', 'a@test.local');
    await crearAdmin('admin', 'b@test.local');
    await crearAdmin('auditor', 'auditor@test.local');
    superadmin = await login('super@test.local');
    adminA = await login('a@test.local');
    adminB = await login('b@test.local');
    auditor = await login('auditor@test.local');
  });

  after(async () => {
    await colaAuditoria.drenar();
    await pool.end();
  });

  describe('[AUTENTICACION] doble token', () => {
    test('clave incorrecta => 401 sin revelar si el correo existe', async () => {
      const res = await request(app).post('/api/auth/login').send({ email: 'a@test.local', password: 'mala' });
      assert.equal(res.status, 401);
      assert.equal((res.body as { error: string }).error, 'Correo o clave incorrectos');
    });

    test('la cookie del refresh es HttpOnly + SameSite=Strict y solo para /api/auth', async () => {
      const res = await request(app).post('/api/auth/login').send({ email: 'auditor@test.local', password: CLAVE });
      const cookie = res.get('set-cookie')?.[0] ?? '';
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Strict/);
      assert.match(cookie, /Path=\/api\/auth/);
      assert.equal('refreshToken' in (res.body as object), false, 'el refresh nunca va en el body');
      auditor = { accessToken: (res.body as { accessToken: string }).accessToken, cookie: cookie.split(';')[0] ?? '' };
    });

    test('[TOKEN REFRESCO] rotacion: el refresh nuevo funciona y reusar el viejo revoca la familia', async () => {
      const sesion = await login('b@test.local');
      const r1 = await request(app).post('/api/auth/refresh').set('Cookie', sesion.cookie);
      assert.equal(r1.status, 200);
      const cookieNueva = r1.get('set-cookie')?.[0]?.split(';')[0] ?? '';
      assert.notEqual(cookieNueva, sesion.cookie);

      // reuso del token viejo => ataque => 401 y se revoca toda la familia
      const reuso = await request(app).post('/api/auth/refresh').set('Cookie', sesion.cookie);
      assert.equal(reuso.status, 401);
      const conNueva = await request(app).post('/api/auth/refresh').set('Cookie', cookieNueva);
      assert.equal(conNueva.status, 401, 'el token legitimo tambien queda revocado');
      adminB = await login('b@test.local');
    });

    test('[TOKEN REFRESCO] un login nuevo revoca la sesion concurrente anterior', async () => {
      const primera = await login('a@test.local');
      const segunda = await login('a@test.local');
      const vieja = await request(app).get('/api/auth/yo').set('Authorization', `Bearer ${primera.accessToken}`);
      assert.equal(vieja.status, 401);
      const nueva = await request(app).get('/api/auth/yo').set('Authorization', `Bearer ${segunda.accessToken}`);
      assert.equal(nueva.status, 200);
      adminA = segunda;
    });

    test('logout revoca el access token de inmediato', async () => {
      const sesion = await login('super@test.local');
      await request(app).post('/api/auth/logout').set('Cookie', sesion.cookie).expect(204);
      const res = await request(app).get('/api/admin/encuestas').set('Authorization', `Bearer ${sesion.accessToken}`);
      assert.equal(res.status, 401);
      superadmin = await login('super@test.local');
    });
  });

  describe('[ROLES Y PERMISOS] [PROPIEDAD DEL RECURSO]', () => {
    test('un admin no puede ver, cerrar ni borrar la encuesta de otro admin (404)', async () => {
      const deA = await crearEncuesta(adminA.accessToken);
      const auth = `Bearer ${adminB.accessToken}`;
      assert.equal(
        (await request(app).get(`/api/admin/encuestas/${deA.id}/resultados`).set('Authorization', auth)).status,
        404,
      );
      assert.equal(
        (
          await request(app)
            .patch(`/api/admin/encuestas/${deA.id}`)
            .set('Authorization', auth)
            .send({ activa: false, version: 1 })
        ).status,
        404,
      );
      assert.equal(
        (await request(app).delete(`/api/admin/encuestas/${deA.id}`).set('Authorization', auth)).status,
        404,
      );
      const lista = await request(app).get('/api/admin/encuestas').set('Authorization', auth);
      assert.equal(
        (lista.body as EncuestaApi[]).some((e) => e.id === deA.id),
        false,
      );
    });

    test('el auditor lee resultados de cualquiera pero no puede crear ni cerrar (403)', async () => {
      const deA = await crearEncuesta(adminA.accessToken);
      const auth = `Bearer ${auditor.accessToken}`;
      assert.equal(
        (await request(app).get(`/api/admin/encuestas/${deA.id}/resultados`).set('Authorization', auth)).status,
        200,
      );
      assert.equal((await request(app).post('/api/admin/encuestas').set('Authorization', auth).send({})).status, 403);
      assert.equal(
        (
          await request(app)
            .patch(`/api/admin/encuestas/${deA.id}`)
            .set('Authorization', auth)
            .send({ activa: false, version: 1 })
        ).status,
        403,
      );
    });

    test('un admin normal no ve la auditoria; el superadmin si', async () => {
      assert.equal(
        (await request(app).get('/api/admin/auditoria').set('Authorization', `Bearer ${adminA.accessToken}`)).status,
        403,
      );
      assert.equal(
        (await request(app).get('/api/admin/auditoria').set('Authorization', `Bearer ${superadmin.accessToken}`))
          .status,
        200,
      );
    });
  });

  describe('[BLOQUEO OPTIMISTA]', () => {
    test('dos admins editan con la misma version: el segundo recibe 409', async () => {
      const e = await crearEncuesta(adminA.accessToken);
      const auth = `Bearer ${adminA.accessToken}`;
      const r1 = await request(app)
        .patch(`/api/admin/encuestas/${e.id}`)
        .set('Authorization', auth)
        .send({ activa: false, version: e.version });
      assert.equal(r1.status, 200);
      assert.equal((r1.body as EncuestaApi).version, e.version + 1);
      const r2 = await request(app)
        .patch(`/api/admin/encuestas/${e.id}`)
        .set('Authorization', auth)
        .send({ activa: true, version: e.version });
      assert.equal(r2.status, 409);
      assert.equal((r2.body as { codigo: string }).codigo, 'CONFLICTO_VERSION');
    });
  });

  describe('[ANTI-FRAUDE] flujo de voto', () => {
    test('voto valido y segundo intento del mismo dispositivo rechazado', async () => {
      const e = await crearEncuesta(adminA.accessToken);
      const huella = nuevaHuella();
      const t = await pedirToken(e.id, huella);
      assert.equal(t.status, 201);
      const ok = await votar(e, (t.body as { token: string }).token, huella);
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
      assert.ok((ok.body as { comprobante: string }).comprobante);

      const otraVez = await pedirToken(e.id, huella);
      assert.equal(otraVez.status, 409);
    });

    test('[TOKEN DE VOTO] un token solo sirve una vez y solo para su huella', async () => {
      const e = await crearEncuesta(adminA.accessToken);
      const huella = nuevaHuella();
      const { token } = (await pedirToken(e.id, huella)).body as { token: string };
      assert.equal((await votar(e, token, nuevaHuella())).status, 403, 'otra huella no puede usar el token');
      assert.equal((await votar(e, token, huella)).status, 201);
      assert.equal((await votar(e, token, huella)).status, 409, 'token ya usado');
      assert.equal((await votar(e, 'A'.repeat(43), huella)).status, 400, 'token inventado');
    });

    test('[CIDR] encuesta restringida a 10.0.0.0/8 y red bloqueada global', async () => {
      const e = await crearEncuesta(adminA.accessToken, { redes_permitidas: ['10.0.0.0/8'] });
      assert.equal((await pedirToken(e.id, nuevaHuella(), '192.168.1.5')).status, 403);
      assert.equal((await pedirToken(e.id, nuevaHuella(), '10.20.30.40')).status, 201);
      const libre = await crearEncuesta(adminA.accessToken);
      assert.equal((await pedirToken(libre.id, nuevaHuella(), '203.0.113.9')).status, 403, 'CIDR_BLOQUEADOS');
    });

    test('[ANTI-FRAUDE] un navegador automatizado es rechazado por riesgo', async () => {
      const e = await crearEncuesta(adminA.accessToken);
      const res = await request(app)
        .post(`/api/encuestas/${e.id}/token`)
        .set('User-Agent', 'HeadlessChrome/120')
        .send({ huella: nuevaHuella(), senales: { canvas: true, webgl: false, webdriver: true } });
      assert.equal(res.status, 403);
      assert.equal((res.body as { codigo: string }).codigo, 'RIESGO_ALTO');
    });

    test('no se puede votar en una encuesta cerrada', async () => {
      const e = await crearEncuesta(adminA.accessToken);
      const huella = nuevaHuella();
      const { token } = (await pedirToken(e.id, huella)).body as { token: string };
      await request(app)
        .patch(`/api/admin/encuestas/${e.id}`)
        .set('Authorization', `Bearer ${adminA.accessToken}`)
        .send({ activa: false, version: e.version })
        .expect(200);
      assert.equal((await votar(e, token, huella)).status, 404);
    });
  });

  describe('[TRANSACCION] [TABULACION] concurrencia', () => {
    test('25 votos simultaneos de dispositivos distintos => conteo exacto (sin votos perdidos)', async () => {
      const e = await crearEncuesta(adminA.accessToken);
      const votantes = await Promise.all(
        Array.from({ length: 25 }, async () => {
          const huella = nuevaHuella();
          const { token } = (await pedirToken(e.id, huella)).body as { token: string };
          return { huella, token };
        }),
      );
      const respuestas = await Promise.all(votantes.map((v, i) => votar(e, v.token, v.huella, i % 2 ? 'Luis' : 'Ana')));
      assert.deepEqual(new Set(respuestas.map((r) => r.status)), new Set([201]));

      const res = await request(app)
        .get(`/api/admin/encuestas/${e.id}/resultados`)
        .set('Authorization', `Bearer ${adminA.accessToken}`);
      const body = res.body as { total_votos: number; preguntas: { conteo: Record<string, number> }[] };
      assert.equal(body.total_votos, 25);
      assert.deepEqual(body.preguntas[0]?.conteo, { Ana: 13, Luis: 12 });
    });

    test('el mismo token enviado 10 veces a la vez => solo 1 voto cuenta', async () => {
      const e = await crearEncuesta(adminA.accessToken);
      const huella = nuevaHuella();
      const { token } = (await pedirToken(e.id, huella)).body as { token: string };
      const respuestas = await Promise.all(Array.from({ length: 10 }, () => votar(e, token, huella)));
      assert.equal(respuestas.filter((r) => r.status === 201).length, 1);
      assert.equal(respuestas.filter((r) => r.status === 409).length, 9);
      const { rows } = await pool.query<{ total_votos: number }>('SELECT total_votos FROM encuestas WHERE id = $1', [
        e.id,
      ]);
      assert.equal(rows[0]?.total_votos, 1);
    });

    test('la misma huella con 2 tokens distintos a la vez => solo 1 voto', async () => {
      const e = await crearEncuesta(adminA.accessToken);
      const huella = nuevaHuella();
      const t1 = ((await pedirToken(e.id, huella)).body as { token: string }).token;
      const t2 = ((await pedirToken(e.id, huella)).body as { token: string }).token;
      const [r1, r2] = await Promise.all([votar(e, t1, huella), votar(e, t2, huella)]);
      assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);
    });
  });

  describe('[AUDITORIA]', () => {
    test('la cadena de hashes queda integra despues de todas las pruebas', async () => {
      await colaAuditoria.drenar();
      const res = await request(app)
        .get('/api/admin/auditoria/verificar')
        .set('Authorization', `Bearer ${auditor.accessToken}`);
      assert.equal(res.status, 200);
      const body = res.body as { integra: boolean; registrosRevisados: number };
      assert.equal(body.integra, true);
      assert.ok(body.registrosRevisados > 20);
    });

    test('los rechazos quedan registrados con su motivo', async () => {
      const res = await request(app)
        .get('/api/admin/auditoria?accion=solicitar_token&resultado=rechazado')
        .set('Authorization', `Bearer ${superadmin.accessToken}`);
      const registros = res.body as { detalle: { codigo?: string } }[];
      const codigos = new Set(registros.map((r) => r.detalle.codigo));
      for (const c of ['YA_VOTO', 'RED_NO_PERMITIDA', 'RED_BLOQUEADA', 'RIESGO_ALTO']) assert.ok(codigos.has(c), c);
    });

    test('[SEGURIDAD] la base de datos impide modificar o borrar la auditoria', async () => {
      await assert.rejects(pool.query(`UPDATE auditoria SET resultado = 'ok'`), /inmutable/);
      await assert.rejects(pool.query('DELETE FROM auditoria'), /inmutable/);
    });
  });

  describe('[ERRORES] [CORRELATION ID]', () => {
    test('toda respuesta trae x-correlation-id y se respeta el que manda el cliente', async () => {
      const res = await request(app).get('/api/health').set('x-correlation-id', 'prueba-12345678');
      assert.equal(res.get('x-correlation-id'), 'prueba-12345678');
      const error = await request(app).get('/api/no-existe');
      assert.equal(error.status, 404);
      assert.equal((error.body as { correlationId: string }).correlationId, error.get('x-correlation-id'));
    });

    test('datos invalidos => 400 con detalle por campo', async () => {
      const res = await request(app).post('/api/auth/login').send({ email: 'no-es-correo' });
      assert.equal(res.status, 400);
      assert.equal((res.body as { codigo: string }).codigo, 'VALIDACION');
    });

    test('JSON mal formado => 400 (no 500)', async () => {
      const res = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{malo');
      assert.equal(res.status, 400);
    });
  });
});
