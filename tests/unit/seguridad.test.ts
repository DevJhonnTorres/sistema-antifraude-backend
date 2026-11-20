// =====================================================================
// [PRUEBAS] [ROLES Y PERMISOS] [AUDITORIA] [TOKEN ACCESO] [VALIDACION] [COLA ASINCRONA]
// Pruebas unitarias de seguridad y piezas de soporte (sin base de datos)
//
// QUE HACE: comprueba cinco piezas puras del backend:
//   1) RBAC + propiedad del recurso (domain/permisos.ts)
//   2) cadena de hashes de la auditoria (domain/cadenaAuditoria.ts, utils/hash.ts)
//   3) JWT del access token (utils/jwt.ts)
//   4) esquemas Zod de entrada (schemas/index.ts)
//   5) cola en memoria con reintentos (utils/cola.ts)
// COMO FUNCIONA:
//   1) Cada test construye datos de ejemplo y llama a la funcion real.
//   2) Compara con `assert` (node:assert/strict).
//   3) Corre con node:test + tsx; no necesita PostgreSQL. El JWT usa el
//      JWT_SECRET de desarrollo definido por defecto en config/env.ts.
// COMO CORRERLO:
//   - Todas las unitarias:  npm run test:unit
//   - Solo este archivo:    node --import tsx --test tests/unit/seguridad.test.ts
// SI QUIERES CAMBIAR ALGO:
//   - Si agregas un rol o permiso nuevo (domain/permisos.ts) -> agrega un test
//     en '[ROLES Y PERMISOS]' que confirme que rol SI y cual NO lo tiene.
//   - Si agregas un campo a crearEncuestaSchema (schemas/index.ts) -> agrega un
//     test en '[VALIDACION] esquemas Zod' (modelo: el del '[CAMPO NOMBRE]').
//   - Si cambias que datos entran al hash de auditoria
//     (calcularHashAuditoria) -> actualiza el helper `crearRegistro`.
// =====================================================================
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

// [ROLES Y PERMISOS] bloque: garantiza la matriz de permisos por rol y la regla 'la encuesta debe ser tuya' (ABAC).
// Si falla: revisa domain/permisos.ts (PERMISOS_POR_ROL, puedeSobreEncuesta).
describe('[ROLES Y PERMISOS] RBAC + propiedad del recurso', () => {
  const duenio = randomUUID();
  const otro = randomUUID();
  const encuesta = { creado_por: duenio };

  // el creador de la encuesta puede editarla
  test('el admin duenio puede editar su encuesta', () => {
    assert.equal(puedeSobreEncuesta({ id: duenio, rol: 'admin' }, encuesta, 'encuestas:editar'), true);
  });
  // un admin que no es el creador no puede editar ni ver resultados (en la API esto responde 404)
  test('otro admin NO puede editar ni ver resultados de una encuesta ajena', () => {
    assert.equal(puedeSobreEncuesta({ id: otro, rol: 'admin' }, encuesta, 'encuestas:editar'), false);
    assert.equal(puedeSobreEncuesta({ id: otro, rol: 'admin' }, encuesta, 'resultados:leer'), false);
  });
  // superadmin tiene encuestas:todas: puede eliminar la encuesta de cualquiera
  test('el superadmin puede todo sobre cualquier encuesta', () => {
    assert.equal(puedeSobreEncuesta({ id: otro, rol: 'superadmin' }, encuesta, 'encuestas:eliminar'), true);
  });
  // el auditor lee todo pero no tiene permisos de escritura (crear, editar, eliminar)
  test('el auditor lee resultados de todas, pero no edita ni crea', () => {
    assert.equal(puedeSobreEncuesta({ id: otro, rol: 'auditor' }, encuesta, 'resultados:leer'), true);
    assert.equal(puedeSobreEncuesta({ id: otro, rol: 'auditor' }, encuesta, 'encuestas:editar'), false);
    assert.equal(tienePermiso('auditor', 'encuestas:crear'), false);
  });
  // el admin normal no ve la auditoria; superadmin y auditor si
  test('solo superadmin y auditor leen la auditoria', () => {
    assert.equal(tienePermiso('admin', 'auditoria:leer'), false);
    assert.equal(tienePermiso('auditor', 'auditoria:leer'), true);
  });
});

// [AUDITORIA] bloque: garantiza que la cadena de hashes detecta cualquier alteracion o borrado.
// Si falla: revisa domain/cadenaAuditoria.ts (calcularHashAuditoria, verificarLote) y utils/hash.ts:jsonCanonico.
describe('[AUDITORIA] cadena de hashes', () => {
  // helper: fabrica un registro valido enlazado a `hashAnterior` con su hash bien calculado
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

  // dos registros enlazados bien => verificarLote devuelve ok y el ultimo hash
  test('una cadena intacta se verifica bien', () => {
    const r1 = crearRegistro('1', HASH_GENESIS, 'crear_encuesta');
    const r2 = crearRegistro('2', r1.hash, 'votar');
    assert.deepEqual(verificarLote([r1, r2], HASH_GENESIS), { ok: true, ultimoHash: r2.hash });
  });

  // cambiar un dato (resultado) de un registro => el hash ya no cuadra y se senala ese id
  test('si se altera el contenido de un registro, se detecta', () => {
    const r1 = crearRegistro('1', HASH_GENESIS, 'crear_encuesta');
    const r2 = crearRegistro('2', r1.hash, 'votar');
    const alterado = { ...r1, resultado: 'rechazado' as const };
    const resultado = verificarLote([alterado, r2], HASH_GENESIS);
    assert.equal(resultado.ok, false);
    if (!resultado.ok) assert.equal(resultado.id, '1');
  });

  // quitar un registro del medio => el enlace hash_anterior se rompe
  test('si se borra un registro del medio, se rompe el enlace', () => {
    const r1 = crearRegistro('1', HASH_GENESIS, 'a');
    const r2 = crearRegistro('2', r1.hash, 'b');
    const r3 = crearRegistro('3', r2.hash, 'c');
    const resultado = verificarLote([r1, r3], HASH_GENESIS);
    assert.equal(resultado.ok, false);
  });

  // jsonb de PostgreSQL puede reordenar claves; jsonCanonico las ordena para que el hash no cambie
  test('jsonCanonico ignora el orden de las claves (jsonb las reordena)', () => {
    assert.equal(jsonCanonico({ b: 1, a: { d: 2, c: 3 } }), jsonCanonico({ a: { c: 3, d: 2 }, b: 1 }));
  });
});

// [TOKEN ACCESO] bloque: garantiza que solo se aceptan JWT firmados por este backend y sin alterar.
// Si falla: revisa utils/jwt.ts (firmarAccessToken, verificarAccessToken).
describe('[TOKEN ACCESO] JWT', () => {
  const usuario = { id: randomUUID(), rol: 'admin' as const, sesionId: randomUUID() };

  // ida y vuelta: lo que se firma se recupera igual (id, rol, sesionId)
  test('firma y verifica un token valido', () => {
    const { token } = firmarAccessToken(usuario);
    assert.deepEqual(verificarAccessToken(token), usuario);
  });
  // token firmado con otro secreto => null
  test('rechaza un token firmado con otra clave', () => {
    const falso = jwt.sign({ rol: 'superadmin', sid: usuario.sesionId }, 'otra-clave-cualquiera-de-32-caracteres!!', {
      subject: usuario.id,
      issuer: 'sistema-antifraude',
    });
    assert.equal(verificarAccessToken(falso), null);
  });
  // cambiar el rol dentro del payload sin la clave (escalada de privilegios) invalida la firma => null
  test('rechaza un token alterado (escalada de rol)', () => {
    const { token } = firmarAccessToken(usuario);
    const [cabecera, , firma] = token.split('.');
    const payloadFalso = Buffer.from(
      JSON.stringify({ sub: usuario.id, rol: 'superadmin', sid: usuario.sesionId }),
    ).toString('base64url');
    assert.equal(verificarAccessToken(`${cabecera}.${payloadFalso}.${firma}`), null);
  });
});

// [VALIDACION] bloque: garantiza que los esquemas rechazan XSS, opciones repetidas, CIDR invalidos y datos mal formados.
// Si falla: revisa schemas/index.ts (crearEncuestaSchema, votarSchema).
describe('[VALIDACION] esquemas Zod', () => {
  // '<' y '>' no se permiten en textos (defensa XSS desde el origen)
  test('crear encuesta: rechaza HTML (XSS) en el titulo', () => {
    const r = crearEncuestaSchema.safeParse({
      titulo: '<script>alert(1)</script>',
      preguntas: [{ texto: 'a', opciones: ['x', 'y'] }],
    });
    assert.equal(r.success, false);
  });
  // dos opciones iguales en una pregunta, o un CIDR con prefijo imposible (/99), se rechazan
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
  // la huella debe ser SHA-256 en hex (64 caracteres) y el token de voto tener 43 caracteres base64url
  test('votar: exige huella SHA-256 y token de 43 caracteres', () => {
    const r = votarSchema.safeParse({ token: 'corto', huella: 'xyz', respuestas: [] });
    assert.equal(r.success, false);
  });
});

// [COLA ASINCRONA] bloque: garantiza orden con concurrencia 1 y reintentos (asi se escribe la auditoria en orden).
// Si falla: revisa utils/cola.ts; las colas reales se crean en contenedor.ts (colaAuditoria, colaMantenimiento).
describe('[COLA ASINCRONA] ColaEnMemoria', () => {
  // tareas con duraciones inversas terminan en el orden en que se encolaron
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

  // una tarea que falla una vez se reintenta y al segundo intento funciona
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
