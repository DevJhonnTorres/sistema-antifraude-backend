// =====================================================================
// [PRUEBAS] Integracion: API completa contra PostgreSQL real
// Cubre: doble token, rotacion y reuso, RBAC/propiedad, bloqueo optimista,
// CIDR, token de un solo uso, votos concurrentes y cadena de auditoria.
//
// QUE HACE: levanta la app Express real (con supertest, sin abrir un puerto) y
//   la prueba de punta a punta contra una base PostgreSQL de pruebas:
//   rutas -> middlewares -> controladores -> servicios -> repositorios -> SQL.
// COMO FUNCIONA:
//   1) preparar.ts fija el entorno, importa la app y expone utilidades.
//   2) before(): vacia y migra la base `antifraude_test` y crea 4 admins
//      (superadmin, 2 admins, auditor) con sesion iniciada.
//   3) Cada describe agrupa una garantia; los helpers `login`, `crearEncuesta`,
//      `pedirToken` y `votar` evitan repetir peticiones.
//   4) after(): drena la cola de auditoria y cierra el pool de conexiones.
//   5) Si no hay PostgreSQL, todo el bloque se omite (skip), no falla.
// COMO CORRERLO (desde backend/):
//   - Requisito: PostgreSQL en marcha (DATABASE_URL del .env apunta al servidor;
//     la base `antifraude_test` se usa/vacia sola; o fija TEST_DATABASE_URL).
//   - Todo (unitarias + integracion):  npm test
//   - Solo este archivo:  node --import tsx --test --test-concurrency=1 tests/integracion/api.test.ts
//   - Un solo bloque por nombre:  node --import tsx --test --test-name-pattern="BLOQUEO OPTIMISTA" tests/integracion/api.test.ts
// SI QUIERES CAMBIAR ALGO:
//   - Para probar un endpoint nuevo -> agrega un `test(...)` dentro del describe
//     que corresponda (o un describe nuevo) usando `request(app)`; modelo: el
//     test de '[BLOQUEO OPTIMISTA]'.
//   - Si cambias un mensaje o codigo de error (ver tabla en GUIA-DE-CAMBIOS.md)
//     -> actualiza los `assert.equal(... codigo ...)` de aqui.
//   - Si agregas un campo obligatorio a la encuesta -> agregalo en `crearEncuesta`
//     (el POST base), o todos los tests que crean encuestas fallaran con 400.
//   - Si cambias los permisos de un rol (domain/permisos.ts) -> revisa el
//     describe '[ROLES Y PERMISOS] [PROPIEDAD DEL RECURSO]'.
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

// [AUTENTICACION] lo que necesita una peticion autenticada: el access token (header Authorization) y la cookie del refresh
interface RespuestaLogin {
  accessToken: string;
  cookie: string;
}

// forma minima de la encuesta que devuelve la API (solo los campos que usan las pruebas)
interface EncuestaApi {
  id: string;
  version: number;
  activa: boolean;
  preguntas: { id: string; opciones: string[] }[];
}

// [BASE DE DATOS] si no hay PostgreSQL, cada describe se omite en vez de fallar
const opciones = { skip: hayBaseDeDatos ? false : 'No hay PostgreSQL de pruebas disponible' };

// [AUTENTICACION] login y extraccion de la cookie del refresh token
const login = async (email: string): Promise<RespuestaLogin> => {
  const res = await request(app).post('/api/auth/login').send({ email, password: CLAVE });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const setCookie = res.get('set-cookie')?.[0] ?? '';
  return { accessToken: (res.body as { accessToken: string }).accessToken, cookie: setCookie.split(';')[0] ?? '' };
};

// [VALIDACION] crea una encuesta valida como el admin del token dado; `extra` sobreescribe campos (ej. redes_permitidas). Espera 201.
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
// paso 2 del voto: envia token, huella y UNA respuesta (la primera pregunta) con la opcion indicada
const votar = (encuesta: EncuestaApi, token: string, huella: string, opcion = 'Ana') =>
  request(app)
    .post(`/api/encuestas/${encuesta.id}/votar`)
    .set('User-Agent', UA_NAVEGADOR)
    .send({ token, huella, respuestas: [{ pregunta_id: encuesta.preguntas[0]?.id, opcion }] });

// bloque raiz: todas las pruebas comparten la misma base y los mismos 4 admins (se crean en before())
describe('[PRUEBAS] API con base de datos', opciones, () => {
  let superadmin: RespuestaLogin;
  let adminA: RespuestaLogin;
  let adminB: RespuestaLogin;
  let auditor: RespuestaLogin;

  // [MIGRACIONES] base limpia + los 4 roles de prueba con sesion iniciada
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

  // espera a que la cola de auditoria termine de escribir y cierra el pool (si no, el proceso no termina)
  after(async () => {
    await colaAuditoria.drenar();
    await pool.end();
  });

  // [AUTENTICACION] [TOKEN ACCESO] [TOKEN REFRESCO] bloque: garantiza el doble token, la cookie segura, la rotacion con deteccion de robo y la revocacion de sesiones.
  // Si falla: revisa services/auth.service.ts, controllers/auth.controller.ts y middlewares/autenticacion.ts.
  describe('[AUTENTICACION] doble token', () => {
    // login con clave mala => 401 con el mismo mensaje que un correo inexistente (no revela que correos existen)
    test('clave incorrecta => 401 sin revelar si el correo existe', async () => {
      const res = await request(app).post('/api/auth/login').send({ email: 'a@test.local', password: 'mala' });
      assert.equal(res.status, 401);
      assert.equal((res.body as { error: string }).error, 'Correo o clave incorrectos');
    });

    // la cookie rt es HttpOnly + SameSite=Strict + Path=/api/auth y el refresh token NUNCA va en el body JSON
    test('la cookie del refresh es HttpOnly + SameSite=Strict y solo para /api/auth', async () => {
      const res = await request(app).post('/api/auth/login').send({ email: 'auditor@test.local', password: CLAVE });
      const cookie = res.get('set-cookie')?.[0] ?? '';
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Strict/);
      assert.match(cookie, /Path=\/api\/auth/);
      assert.equal('refreshToken' in (res.body as object), false, 'el refresh nunca va en el body');
      auditor = { accessToken: (res.body as { accessToken: string }).accessToken, cookie: cookie.split(';')[0] ?? '' };
    });

    // refrescar entrega un token nuevo; reusar el viejo (posible robo) revoca TODA la familia, incluido el token legitimo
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

    // un login nuevo cierra la sesion anterior: su access token deja de servir de inmediato (401)
    test('[TOKEN REFRESCO] un login nuevo revoca la sesion concurrente anterior', async () => {
      const primera = await login('a@test.local');
      const segunda = await login('a@test.local');
      const vieja = await request(app).get('/api/auth/yo').set('Authorization', `Bearer ${primera.accessToken}`);
      assert.equal(vieja.status, 401);
      const nueva = await request(app).get('/api/auth/yo').set('Authorization', `Bearer ${segunda.accessToken}`);
      assert.equal(nueva.status, 200);
      adminA = segunda;
    });

    // logout: el access token deja de servir al instante porque su sesion fue revocada
    test('logout revoca el access token de inmediato', async () => {
      const sesion = await login('super@test.local');
      await request(app).post('/api/auth/logout').set('Cookie', sesion.cookie).expect(204);
      const res = await request(app).get('/api/admin/encuestas').set('Authorization', `Bearer ${sesion.accessToken}`);
      assert.equal(res.status, 401);
      superadmin = await login('super@test.local');
    });
  });

  // [ROLES Y PERMISOS] [PROPIEDAD DEL RECURSO] bloque: garantiza RBAC (rol) y ABAC (ser duenio de la encuesta).
  // Si falla: revisa domain/permisos.ts, middlewares/autenticacion.ts y EncuestasService.obtenerConPermiso.
  describe('[ROLES Y PERMISOS] [PROPIEDAD DEL RECURSO]', () => {
    // admin B sobre la encuesta de admin A => 404 (no 403: no se revela que existe) y no aparece en su lista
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

    // el auditor lee resultados de cualquiera (200) pero crear o cerrar da 403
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

    // auditoria:leer solo lo tienen superadmin y auditor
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

  // [BLOQUEO OPTIMISTA] bloque: garantiza que dos ediciones con la misma version no se pisan (la segunda recibe 409 CONFLICTO_VERSION).
  // Si falla: revisa repositories/encuestas.repository.ts:cambiarEstado y EncuestasService.cambiarEstado.
  describe('[BLOQUEO OPTIMISTA]', () => {
    // la primera edicion sube la version (+1); la segunda, con la version vieja, es rechazada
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

  // [ANTI-FRAUDE] [TOKEN DE VOTO] [CIDR] bloque: garantiza el flujo de dos pasos, la huella unica, el token de un solo uso, las redes y el puntaje de riesgo.
  // Si falla: revisa services/votos.service.ts, domain/antifraude.ts y utils/cidr.ts.
  describe('[ANTI-FRAUDE] flujo de voto', () => {
    // voto completo (token -> voto 201 con comprobante) y el mismo dispositivo ya no puede pedir otro token (409 YA_VOTO)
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

    // otra huella no puede usar el token (403), usarlo dos veces da 409, un token inventado da 400
    test('[TOKEN DE VOTO] un token solo sirve una vez y solo para su huella', async () => {
      const e = await crearEncuesta(adminA.accessToken);
      const huella = nuevaHuella();
      const { token } = (await pedirToken(e.id, huella)).body as { token: string };
      assert.equal((await votar(e, token, nuevaHuella())).status, 403, 'otra huella no puede usar el token');
      assert.equal((await votar(e, token, huella)).status, 201);
      assert.equal((await votar(e, token, huella)).status, 409, 'token ya usado');
      assert.equal((await votar(e, 'A'.repeat(43), huella)).status, 400, 'token inventado');
    });

    // redes_permitidas = 10.0.0.0/8: una IP de 192.168.x es rechazada y una de 10.x pasa; ademas CIDR_BLOQUEADOS (203.0.113.0/24, ver preparar.ts) bloquea en cualquier encuesta
    test('[CIDR] encuesta restringida a 10.0.0.0/8 y red bloqueada global', async () => {
      const e = await crearEncuesta(adminA.accessToken, { redes_permitidas: ['10.0.0.0/8'] });
      assert.equal((await pedirToken(e.id, nuevaHuella(), '192.168.1.5')).status, 403);
      assert.equal((await pedirToken(e.id, nuevaHuella(), '10.20.30.40')).status, 201);
      const libre = await crearEncuesta(adminA.accessToken);
      assert.equal((await pedirToken(libre.id, nuevaHuella(), '203.0.113.9')).status, 403, 'CIDR_BLOQUEADOS');
    });

    // webdriver + user-agent headless supera el umbral => 403 RIESGO_ALTO
    test('[ANTI-FRAUDE] un navegador automatizado es rechazado por riesgo', async () => {
      const e = await crearEncuesta(adminA.accessToken);
      const res = await request(app)
        .post(`/api/encuestas/${e.id}/token`)
        .set('User-Agent', 'HeadlessChrome/120')
        .send({ huella: nuevaHuella(), senales: { canvas: true, webgl: false, webdriver: true } });
      assert.equal(res.status, 403);
      assert.equal((res.body as { codigo: string }).codigo, 'RIESGO_ALTO');
    });

    // token pedido, encuesta cerrada despues, voto => 404 (la encuesta cerrada no se encuentra)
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

  // [TRANSACCION] [TABULACION] [BLOQUEO PESIMISTA] bloque: garantiza que los votos simultaneos no se pierden ni se duplican (SERIALIZABLE + FOR UPDATE + unique).
  // Si falla: revisa services/votos.service.ts:votar, repositories/tokensVoto.repository.ts:bloquearPorHash y config/db.ts:transaccionador.
  describe('[TRANSACCION] [TABULACION] concurrencia', () => {
    // 25 dispositivos distintos votan a la vez: todos 201, total_votos = 25 y el conteo por opcion exacto (13 + 12)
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

    // el mismo token 10 veces en paralelo: solo 1 voto cuenta (201), 9 reciben 409, y total_votos queda en 1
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

    // una huella con 2 tokens distintos a la vez: gana uno y el otro choca con el unique (encuesta_id, huella_hash) => 409
    test('la misma huella con 2 tokens distintos a la vez => solo 1 voto', async () => {
      const e = await crearEncuesta(adminA.accessToken);
      const huella = nuevaHuella();
      const t1 = ((await pedirToken(e.id, huella)).body as { token: string }).token;
      const t2 = ((await pedirToken(e.id, huella)).body as { token: string }).token;
      const [r1, r2] = await Promise.all([votar(e, t1, huella), votar(e, t2, huella)]);
      assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);
    });
  });

  // [AUDITORIA] bloque: garantiza que la bitacora es integra, registra los rechazos con su motivo y es inmutable en la base.
  // Si falla: revisa services/auditoria.service.ts, domain/cadenaAuditoria.ts y el trigger de migrations/001_esquema_inicial.sql.
  describe('[AUDITORIA]', () => {
    // despues de todas las pruebas anteriores, /auditoria/verificar confirma que la cadena no se rompio (corre en este orden: depende de los registros creados antes)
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

    // cada rechazo de solicitar_token quedo guardado con su codigo (YA_VOTO, RED_NO_PERMITIDA, RED_BLOQUEADA, RIESGO_ALTO)
    test('los rechazos quedan registrados con su motivo', async () => {
      const res = await request(app)
        .get('/api/admin/auditoria?accion=solicitar_token&resultado=rechazado')
        .set('Authorization', `Bearer ${superadmin.accessToken}`);
      const registros = res.body as { detalle: { codigo?: string } }[];
      const codigos = new Set(registros.map((r) => r.detalle.codigo));
      for (const c of ['YA_VOTO', 'RED_NO_PERMITIDA', 'RED_BLOQUEADA', 'RIESGO_ALTO']) assert.ok(codigos.has(c), c);
    });

    // el trigger de la migracion 001 rechaza UPDATE y DELETE sobre `auditoria` aunque se haga directo por SQL
    test('[SEGURIDAD] la base de datos impide modificar o borrar la auditoria', async () => {
      await assert.rejects(pool.query(`UPDATE auditoria SET resultado = 'ok'`), /inmutable/);
      await assert.rejects(pool.query('DELETE FROM auditoria'), /inmutable/);
    });
  });

  // [ERRORES] [CORRELATION ID] bloque: garantiza el formato uniforme de errores y el x-correlation-id en cada respuesta.
  // Si falla: revisa middlewares/correlationId.ts y middlewares/errores.ts.
  describe('[ERRORES] [CORRELATION ID]', () => {
    // se respeta el id que manda el cliente y los errores traen el mismo id en cuerpo y cabecera
    test('toda respuesta trae x-correlation-id y se respeta el que manda el cliente', async () => {
      const res = await request(app).get('/api/health').set('x-correlation-id', 'prueba-12345678');
      assert.equal(res.get('x-correlation-id'), 'prueba-12345678');
      const error = await request(app).get('/api/no-existe');
      assert.equal(error.status, 404);
      assert.equal((error.body as { correlationId: string }).correlationId, error.get('x-correlation-id'));
    });

    // Zod rechaza => 400 con codigo VALIDACION y detalle por campo
    test('datos invalidos => 400 con detalle por campo', async () => {
      const res = await request(app).post('/api/auth/login').send({ email: 'no-es-correo' });
      assert.equal(res.status, 400);
      assert.equal((res.body as { codigo: string }).codigo, 'VALIDACION');
    });

    // un cuerpo que no es JSON valido => 400 JSON_INVALIDO (no 500)
    test('JSON mal formado => 400 (no 500)', async () => {
      const res = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{malo');
      assert.equal(res.status, 400);
    });
  });
});
