// =====================================================================
// [CIDR] Validacion de IPs contra rangos CIDR (IPv4 e IPv6), sin librerias
// Ej: ipEnCidr('192.168.1.40', '192.168.1.0/24') => true
// La IP se convierte a un numero BigInt y se comparan los primeros N bits.
// =====================================================================
import { isIPv4, isIPv6 } from 'node:net';

interface IpNumerica {
  version: 4 | 6;
  valor: bigint;
}

// [CIDR] '::ffff:1.2.3.4' (IPv4 dentro de IPv6, comun en Node) => '1.2.3.4'
export const normalizarIp = (ip: string): string => {
  const limpia =
    ip
      .trim()
      .replace(/^\[|\]$/g, '')
      .split('%')[0] ?? '';
  const mapeada = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(limpia);
  return mapeada?.[1] ?? limpia;
};

const ipv4ANumero = (ip: string): bigint =>
  ip.split('.').reduce((acc, octeto) => (acc << 8n) | BigInt(Number(octeto)), 0n);

const ipv6ANumero = (ip: string): bigint => {
  // [CIDR] si termina en IPv4 (ej ::1.2.3.4) se pasa a dos grupos hexadecimales
  let texto = ip;
  const finalV4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(texto);
  if (finalV4?.[1]) {
    const n = ipv4ANumero(finalV4[1]);
    texto = texto.replace(finalV4[1], `${(n >> 16n).toString(16)}:${(n & 0xffffn).toString(16)}`);
  }
  const [izquierda = '', derecha] = texto.split('::');
  const gruposIzq = izquierda ? izquierda.split(':') : [];
  const gruposDer = derecha ? derecha.split(':') : [];
  const relleno = derecha === undefined ? [] : Array<string>(8 - gruposIzq.length - gruposDer.length).fill('0');
  return [...gruposIzq, ...relleno, ...gruposDer].reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || '0', 16)), 0n);
};

const aNumero = (ip: string): IpNumerica | null => {
  const limpia = normalizarIp(ip);
  if (isIPv4(limpia)) return { version: 4, valor: ipv4ANumero(limpia) };
  if (isIPv6(limpia)) return { version: 6, valor: ipv6ANumero(limpia) };
  return null;
};

interface RangoCidr {
  red: IpNumerica;
  prefijo: number;
}

const parsearCidr = (cidr: string): RangoCidr | null => {
  const [ipTexto, prefijoTexto] = cidr.trim().split('/');
  if (!ipTexto) return null;
  const red = aNumero(ipTexto);
  if (!red) return null;
  const maximo = red.version === 4 ? 32 : 128;
  const prefijo = prefijoTexto === undefined ? maximo : Number(prefijoTexto);
  if (
    !Number.isInteger(prefijo) ||
    prefijo < 0 ||
    prefijo > maximo ||
    (prefijoTexto !== undefined && !/^\d+$/.test(prefijoTexto))
  ) {
    return null;
  }
  return { red, prefijo };
};

// [CIDR] [VALIDACION] true si el texto es un CIDR o IP valida
export const esCidrValido = (cidr: string): boolean => parsearCidr(cidr) !== null;

const mascara = (bits: number, prefijo: number): bigint => {
  const total = BigInt(bits);
  const p = BigInt(prefijo);
  return p === 0n ? 0n : ((1n << p) - 1n) << (total - p);
};

// [CIDR] true si la IP pertenece al rango
export const ipEnCidr = (ip: string, cidr: string): boolean => {
  const direccion = aNumero(ip);
  const rango = parsearCidr(cidr);
  if (!direccion || !rango || direccion.version !== rango.red.version) return false;
  const m = mascara(direccion.version === 4 ? 32 : 128, rango.prefijo);
  return (direccion.valor & m) === (rango.red.valor & m);
};

export const ipEnAlgunCidr = (ip: string, rangos: readonly string[]): boolean => rangos.some((c) => ipEnCidr(ip, c));

// [ANTI-FRAUDE] segmento de red de la IP: /24 en IPv4 y /64 en IPv6 (para detectar rafagas desde una misma red)
export const segmentoDeRed = (ip: string): string => {
  const direccion = aNumero(ip);
  if (!direccion) return 'desconocida';
  if (direccion.version === 4) return `v4:${(direccion.valor >> 8n).toString(16)}/24`;
  return `v6:${(direccion.valor >> 64n).toString(16)}/64`;
};
