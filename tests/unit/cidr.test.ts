// [PRUEBAS] [CIDR] pruebas unitarias del algoritmo de rangos de red
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { esCidrValido, ipEnAlgunCidr, ipEnCidr, normalizarIp, segmentoDeRed } from '../../src/utils/cidr.js';

describe('[CIDR] ipEnCidr', () => {
  test('IPv4 dentro y fuera de un /24', () => {
    assert.equal(ipEnCidr('192.168.1.40', '192.168.1.0/24'), true);
    assert.equal(ipEnCidr('192.168.2.40', '192.168.1.0/24'), false);
  });

  test('prefijos limite: /0 acepta todo, /32 solo una IP', () => {
    assert.equal(ipEnCidr('8.8.8.8', '0.0.0.0/0'), true);
    assert.equal(ipEnCidr('10.0.0.1', '10.0.0.1/32'), true);
    assert.equal(ipEnCidr('10.0.0.2', '10.0.0.1/32'), false);
  });

  test('prefijo que no cae en un octeto (/20)', () => {
    assert.equal(ipEnCidr('172.16.15.255', '172.16.0.0/20'), true);
    assert.equal(ipEnCidr('172.16.16.0', '172.16.0.0/20'), false);
  });

  test('IPv4 mapeada en IPv6 (formato de Node) se trata como IPv4', () => {
    assert.equal(normalizarIp('::ffff:10.1.2.3'), '10.1.2.3');
    assert.equal(ipEnCidr('::ffff:10.1.2.3', '10.0.0.0/8'), true);
  });

  test('IPv6 con abreviatura ::', () => {
    assert.equal(ipEnCidr('2001:db8::1', '2001:db8::/32'), true);
    assert.equal(ipEnCidr('2001:db9::1', '2001:db8::/32'), false);
    assert.equal(ipEnCidr('::1', '::1/128'), true);
  });

  test('no mezcla versiones ni acepta basura', () => {
    assert.equal(ipEnCidr('10.0.0.1', '::/0'), false);
    assert.equal(ipEnCidr('no-es-ip', '10.0.0.0/8'), false);
  });

  test('ipEnAlgunCidr revisa una lista', () => {
    assert.equal(ipEnAlgunCidr('10.0.0.5', ['192.168.0.0/16', '10.0.0.0/8']), true);
    assert.equal(ipEnAlgunCidr('10.0.0.5', []), false);
  });
});

describe('[CIDR] esCidrValido', () => {
  test('acepta CIDR e IPs sueltas validas', () => {
    for (const c of ['10.0.0.0/8', '192.168.1.1', '2001:db8::/48', '0.0.0.0/0']) assert.equal(esCidrValido(c), true, c);
  });
  test('rechaza prefijos fuera de rango o mal escritos', () => {
    for (const c of ['10.0.0.0/33', '10.0.0.0/-1', '10.0.0/8', '300.1.1.1/8', '2001:db8::/129', '10.0.0.0/8a', '']) {
      assert.equal(esCidrValido(c), false, c);
    }
  });
});

describe('[ANTI-FRAUDE] segmentoDeRed', () => {
  test('dos IPs del mismo /24 comparten segmento', () => {
    assert.equal(segmentoDeRed('192.168.1.10'), segmentoDeRed('192.168.1.200'));
    assert.notEqual(segmentoDeRed('192.168.1.10'), segmentoDeRed('192.168.2.10'));
  });
});
