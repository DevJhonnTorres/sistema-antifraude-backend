// =====================================================================
// [PRUEBAS] [CIDR] Algoritmo de rangos de red (IPv4 / IPv6)
//
// QUE HACE: comprueba, sin base de datos, utils/cidr.ts: si una IP cae dentro
//   de un rango CIDR, si un CIDR esta bien escrito y como se agrupa una IP en su
//   segmento de red (/24 en IPv4, /64 en IPv6).
// COMO FUNCIONA:
//   1) Cada test llama a la funcion con IPs y rangos de ejemplo.
//   2) Compara el resultado con `assert` (node:assert/strict).
//   3) Corre con node:test + tsx; no usa PostgreSQL.
// COMO CORRERLO:
//   - Todas las unitarias:  npm run test:unit
//   - Solo este archivo:    node --import tsx --test tests/unit/cidr.test.ts
// SI QUIERES CAMBIAR ALGO:
//   - Si cambias como se calcula el segmento de red (segmentoDeRed) -> ajusta
//     el bloque '[ANTI-FRAUDE] segmentoDeRed' (afecta la deteccion de rafagas
//     en VotosService.solicitarToken).
//   - Si aceptas un formato nuevo de CIDR en esCidrValido -> agrega el caso
//     al test 'acepta CIDR e IPs sueltas validas' o a 'rechaza ...'.
//   - Los CIDR de las encuestas se validan en schemas/index.ts
//     (crearEncuestaSchema.redes_permitidas) con esCidrValido.
// =====================================================================
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { esCidrValido, ipEnAlgunCidr, ipEnCidr, normalizarIp, segmentoDeRed } from '../../src/utils/cidr.js';

// [CIDR] bloque: garantiza que ipEnCidr dice la verdad para IPv4, IPv6, prefijos raros y entradas basura.
// Si falla: revisa utils/cidr.ts:ipEnCidr (lo usa VotosService.validarRed para CIDR_BLOQUEADOS y redes_permitidas).
describe('[CIDR] ipEnCidr', () => {
  // caso basico: 192.168.1.40 esta en 192.168.1.0/24 y 192.168.2.40 no
  test('IPv4 dentro y fuera de un /24', () => {
    assert.equal(ipEnCidr('192.168.1.40', '192.168.1.0/24'), true);
    assert.equal(ipEnCidr('192.168.2.40', '192.168.1.0/24'), false);
  });

  // /0 = toda internet, /32 = una sola IP
  test('prefijos limite: /0 acepta todo, /32 solo una IP', () => {
    assert.equal(ipEnCidr('8.8.8.8', '0.0.0.0/0'), true);
    assert.equal(ipEnCidr('10.0.0.1', '10.0.0.1/32'), true);
    assert.equal(ipEnCidr('10.0.0.2', '10.0.0.1/32'), false);
  });

  // /20 no coincide con un limite de octeto: hay que comparar bits, no bytes
  test('prefijo que no cae en un octeto (/20)', () => {
    assert.equal(ipEnCidr('172.16.15.255', '172.16.0.0/20'), true);
    assert.equal(ipEnCidr('172.16.16.0', '172.16.0.0/20'), false);
  });

  // Node entrega '::ffff:10.1.2.3' para IPv4 detras de un socket IPv6; normalizarIp lo vuelve IPv4 para que el CIDR funcione
  test('IPv4 mapeada en IPv6 (formato de Node) se trata como IPv4', () => {
    assert.equal(normalizarIp('::ffff:10.1.2.3'), '10.1.2.3');
    assert.equal(ipEnCidr('::ffff:10.1.2.3', '10.0.0.0/8'), true);
  });

  // IPv6 con '::' abreviado se expande bien (el algoritmo usa BigInt)
  test('IPv6 con abreviatura ::', () => {
    assert.equal(ipEnCidr('2001:db8::1', '2001:db8::/32'), true);
    assert.equal(ipEnCidr('2001:db9::1', '2001:db8::/32'), false);
    assert.equal(ipEnCidr('::1', '::1/128'), true);
  });

  // una IPv4 nunca cae en un rango IPv6 y un texto que no es IP devuelve false (no lanza error)
  test('no mezcla versiones ni acepta basura', () => {
    assert.equal(ipEnCidr('10.0.0.1', '::/0'), false);
    assert.equal(ipEnCidr('no-es-ip', '10.0.0.0/8'), false);
  });

  // ipEnAlgunCidr: true si cae en CUALQUIER rango de la lista; con lista vacia es false (ojo: VotosService trata lista vacia de redes_permitidas como 'cualquier red' antes de llamarla)
  test('ipEnAlgunCidr revisa una lista', () => {
    assert.equal(ipEnAlgunCidr('10.0.0.5', ['192.168.0.0/16', '10.0.0.0/8']), true);
    assert.equal(ipEnAlgunCidr('10.0.0.5', []), false);
  });
});

// [CIDR] [VALIDACION] bloque: garantiza que solo se guarden rangos bien escritos (los usa crearEncuestaSchema).
describe('[CIDR] esCidrValido', () => {
  // acepta 'a.b.c.d/n', una IP suelta (equivale a /32) e IPv6
  test('acepta CIDR e IPs sueltas validas', () => {
    for (const c of ['10.0.0.0/8', '192.168.1.1', '2001:db8::/48', '0.0.0.0/0']) assert.equal(esCidrValido(c), true, c);
  });
  // rechaza prefijo > 32 (IPv4) o > 128 (IPv6), octetos > 255, formatos incompletos y vacio
  test('rechaza prefijos fuera de rango o mal escritos', () => {
    for (const c of ['10.0.0.0/33', '10.0.0.0/-1', '10.0.0/8', '300.1.1.1/8', '2001:db8::/129', '10.0.0.0/8a', '']) {
      assert.equal(esCidrValido(c), false, c);
    }
  });
});

// [ANTI-FRAUDE] bloque: garantiza que IPs vecinas comparten segmento (base de la deteccion de rafagas por red).
describe('[ANTI-FRAUDE] segmentoDeRed', () => {
  // 192.168.1.10 y 192.168.1.200 comparten segmento; 192.168.2.10 no
  test('dos IPs del mismo /24 comparten segmento', () => {
    assert.equal(segmentoDeRed('192.168.1.10'), segmentoDeRed('192.168.1.200'));
    assert.notEqual(segmentoDeRed('192.168.1.10'), segmentoDeRed('192.168.2.10'));
  });
});
