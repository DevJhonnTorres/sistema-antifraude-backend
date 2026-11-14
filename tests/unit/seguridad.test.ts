// [PRUEBAS] [ROLES Y PERMISOS] [AUDITORIA] [TOKEN ACCESO] [VALIDACION] [COLA ASINCRONA]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import jwt from 'jsonwebtoken';
import { calcularHashAuditoria, HASH_GENESIS, verificarLote } from '../../src/domain/cadenaAuditoria.js';
import { puedeSobreEncuesta, tienePermiso } from '../../src/domain/permisos.js';
import type { RegistroAuditoria } from '../../src/domain/tipos.js';
import { crearEncuestaSchema, votarSchema } from '../../src/schemas/index.js';
import { ColaEnMemoria } from '../../src/utils/cola.js';
import { jsonCanonico } from '../../src/utils/hash.js';
import { firmarAccessToken, verificarAccessToken } from '../../src/utils/jwt.js';

describe('[ROLES Y PERMISOS] RBAC + propiedad del recurso', () => {
  const duenio = randomUUID();
  const otro = randomUUID();
  const encuesta = { creado_por: duenio };

  test('el admin duenio puede editar su encuesta', () => {
    assert.equal(puedeSobreEncuesta({ id: duenio, rol: 'admin' }, encuesta, 'encuestas:editar'), true);
  });
  test('otro admin NO puede editar ni ver resultados de una encuesta ajena', () => {
    assert.equal(puedeSobreEncuesta({ id: otro, rol: 'admin' }, encuesta, 'encuestas:editar'), false);
    assert.equal(puedeSobreEncuesta({ id: otro, rol: 'admin' }, encuesta, 'resultados:leer'), false);
  });
  test('el superadmin puede todo sobre cualquier encuesta', () => {
    assert.equal(puedeSobreEncuesta({ id: otro, rol: 'superadmin' }, encuesta, 'encuestas:eliminar'), true);
  });
  test('el auditor lee resultados de todas, pero no edita ni crea', () => {
    assert.equal(puedeSobreEncuesta({ id: otro, rol: 'auditor' }, encuesta, 'resultados:leer'), true);
    assert.equal(puedeSobreEncuesta({ id: otro, rol: 'auditor' }, encuesta, 'encuestas:editar'), false);
    assert.equal(tienePermiso('auditor', 'encuestas:crear'), false);
  });
  test('solo superadmin y auditor leen la auditoria', () => {
    assert.equal(tienePermiso('admin', 'auditoria:leer'), false);
    assert.equal(tienePermiso('auditor', 'auditoria:leer'), true);
  });
});

describe('[AUDITORIA] cadena de hashes', () => {
  const crearRegistro = (id: string, hashAnterior: string, accion: string): RegistroAuditoria => {
    const creadoEn = new Date('2026-01-01T00:00:00.000Z');
    const base = {
      accion,
      entidad: 'encuesta',
      entidadId: 'e1',
      actor: 'admin' as const,
      actorId: 'a1',
      ipHash: 'ip',
      resultado: 'ok' as const,
      detalle: { b: 2, a: 1 },
      correlationId: 'c1',
    };
    return {
      id,
      created_at: creadoEn,
      accion,
      entidad: base.entidad,
      entidad_id: base.entidadId,
      actor: base.actor,
      actor_id: base.actorId,
      ip_hash: base.ipHash,
      resultado: base.resultado,
      detalle: base.detalle,
      correlation_id: base.correlationId,
      hash_anterior: hashAnterior,
      hash: calcularHashAuditoria(hashAnterior, { ...base, creadoEn }),
    };
  };

  test('una cadena intacta se verifica bien', () => {
    const r1 = crearRegistro('1', HASH_GENESIS, 'crear_encuesta');
    const r2 = crearRegistro('2', r1.hash, 'votar');
    assert.deepEqual(verificarLote([r1, r2], HASH_GENESIS), { ok: true, ultimoHash: r2.hash });
  });

  test('si se altera el contenido de un registro, se detecta', () => {
    const r1 = crearRegistro('1', HASH_GENESIS, 'crear_encuesta');
    const r2 = crearRegistro('2', r1.hash, 'votar');
    const alterado = { ...r1, resultado: 'rechazado' as const };
    const resultado = verificarLote([alterado, r2], HASH_GENESIS);
    assert.equal(resultado.ok, false);
    if (!resultado.ok) assert.equal(resultado.id, '1');
  });

  test('si se borra un registro del medio, se rompe el enlace', () => {
    const r1 = crearRegistro('1', HASH_GENESIS, 'a');
    const r2 = crearRegistro('2', r1.hash, 'b');
    const r3 = crearRegistro('3', r2.hash, 'c');
    const resultado = verificarLote([r1, r3], HASH_GENESIS);
    assert.equal(resultado.ok, false);
  });

  test('jsonCanonico ignora el orden de las claves (jsonb las reordena)', () => {
    assert.equal(jsonCanonico({ b: 1, a: { d: 2, c: 3 } }), jsonCanonico({ a: { c: 3, d: 2 }, b: 1 }));
  });
});

describe('[TOKEN ACCESO] JWT', () => {
  const usuario = { id: randomUUID(), rol: 'admin' as const, sesionId: randomUUID() };

  test('firma y verifica un token valido', () => {
    const { token } = firmarAccessToken(usuario);
    assert.deepEqual(verificarAccessToken(token), usuario);
  });
  test('rechaza un token firmado con otra clave', () => {
    const falso = jwt.sign({ rol: 'superadmin', sid: usuario.sesionId }, 'otra-clave-cualquiera-de-32-caracteres!!', {
      subject: usuario.id,
      issuer: 'sistema-antifraude',
    });
    assert.equal(verificarAccessToken(falso), null);
  });
  test('rechaza un token alterado (escalada de rol)', () => {
    const { token } = firmarAccessToken(usuario);
    const [cabecera, , firma] = token.split('.');
    const payloadFalso = Buffer.from(
      JSON.stringify({ sub: usuario.id, rol: 'superadmin', sid: usuario.sesionId }),
    ).toString('base64url');
    assert.equal(verificarAccessToken(`${cabecera}.${payloadFalso}.${firma}`), null);
  });
});

describe('[VALIDACION] esquemas Zod', () => {
  test('crear encuesta: rechaza HTML (XSS) en el titulo', () => {
    const r = crearEncuestaSchema.safeParse({
      titulo: '<script>alert(1)</script>',
      preguntas: [{ texto: 'a', opciones: ['x', 'y'] }],
    });
    assert.equal(r.success, false);
  });
  test('crear encuesta: rechaza opciones repetidas y CIDR invalido', () => {
    assert.equal(
      crearEncuestaSchema.safeParse({ titulo: 't', preguntas: [{ texto: 'a', opciones: ['x', 'x'] }] }).success,
      false,
    );
    assert.equal(
      crearEncuestaSchema.safeParse({
        titulo: 't',
        redes_permitidas: ['10.0.0.0/99'],
        preguntas: [{ texto: 'a', opciones: ['x', 'y'] }],
      }).success,
      false,
    );
  });
  // [CAMPO NOMBRE] el nombre debe tener entre 3 y 15 caracteres
  test('crear encuesta: nombre entre 3 y 15 caracteres', () => {
    const base = { titulo: 'Delegado 2026', preguntas: [{ texto: 'a', opciones: ['x', 'y'] }] };
    assert.equal(crearEncuestaSchema.safeParse({ ...base, nombre: 'ab' }).success, false);
    assert.equal(crearEncuestaSchema.safeParse({ ...base, nombre: 'a'.repeat(16) }).success, false);
    assert.equal(crearEncuestaSchema.safeParse({ ...base }).success, false);
    assert.equal(crearEncuestaSchema.safeParse({ ...base, nombre: 'Delegado' }).success, true);
  });
  test('votar: exige huella SHA-256 y token de 43 caracteres', () => {
    const r = votarSchema.safeParse({ token: 'corto', huella: 'xyz', respuestas: [] });
    assert.equal(r.success, false);
  });
});

describe('[COLA ASINCRONA] ColaEnMemoria', () => {
  test('ejecuta en orden con concurrencia 1', async () => {
    const cola = new ColaEnMemoria({ concurrencia: 1 });
    const orden: number[] = [];
    for (const n of [1, 2, 3]) {
      cola.encolar(`t${n}`, async () => {
        await new Promise((r) => setTimeout(r, 5 * (4 - n)));
        orden.push(n);
      });
    }
    await cola.drenar();
    assert.deepEqual(orden, [1, 2, 3]);
  });

  test('reintenta una tarea que falla y luego funciona', async () => {
    const cola = new ColaEnMemoria({ reintentos: 2, esperaBaseMs: 1 });
    let intentos = 0;
    cola.encolar('inestable', async () => {
      intentos += 1;
      if (intentos < 2) throw new Error('fallo temporal');
    });
    await cola.drenar();
    assert.equal(intentos, 2);
  });
});
