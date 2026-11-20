// =====================================================================
// [CIDR] [ANTI-FRAUDE] Validacion de IPs contra rangos CIDR (IPv4 e IPv6), sin librerias
// Ej: ipEnCidr('192.168.1.40', '192.168.1.0/24') => true
// La IP se convierte a un numero BigInt y se comparan los primeros N bits.
//
// QUE HACE: decide si una IP pertenece a una red (CIDR), valida textos CIDR
// y calcula el "segmento de red" de una IP para detectar rafagas de votos.
// COMO FUNCIONA:
//   1) `normalizarIp` limpia la IP ('::ffff:1.2.3.4' => '1.2.3.4').
//   2) `aNumero` la convierte a BigInt (IPv4: 32 bits, IPv6: 128 bits).
//   3) `mascara(bits, prefijo)` arma la mascara de red; se comparan
//      (ip & mascara) y (red & mascara).
//   4) Versiones distintas (IPv4 vs IPv6) nunca coinciden.
// QUIEN LO USA: services/votos.service.ts (`ipEnAlgunCidr` contra CIDR_BLOQUEADOS
//   y redes_permitidas; `segmentoDeRed` para contar votos por red),
//   schemas/index.ts (`esCidrValido` al crear una encuesta),
//   controllers/votos.controller.ts (`normalizarIp`). Pruebas: tests/unit/cidr.test.ts.
// SI QUIERES CAMBIAR ALGO:
//   - Para agregar una IP/CIDR bloqueada globalmente -> NO edites codigo:
//     agrega el valor a CIDR_BLOQUEADOS en .env (config/env.ts la convierte
//     en `env.cidrBloqueados`; contenedor.ts la pasa a VotosService).
//   - Para cambiar el tamanio del segmento de red (hoy /24 IPv4 y /64 IPv6)
//     -> edita los desplazamientos `>> 8n` y `>> 64n` y los textos '/24' y
//     '/64' en `segmentoDeRed`. OJO: cambia los hashes de red nuevos, asi
//     que el conteo reciente se mezcla con los viejos (VotosRepo.contarRecientesPorRed).
//   - Para aceptar mas formatos de IP -> `normalizarIp` / `aNumero`, y agrega
//     un caso en tests/unit/cidr.test.ts.
// =====================================================================
import { isIPv4, isIPv6 } from 'node:net';

/** [CIDR] IpNumerica: una IP ya convertida a numero; `version` evita comparar IPv4 con IPv6. */
interface IpNumerica {
  version: 4 | 6;
  valor: bigint;
}

/**
 * [CIDR] normalizarIp: deja la IP en formato limpio y comparable.
 * COMO FUNCIONA: 1) quita espacios y corchetes [..] 2) quita la zona '%eth0' 3) '::ffff:a.b.c.d' => 'a.b.c.d'.
 * RECIBE: texto de IP. DEVUELVE: IP normalizada (no valida que sea una IP real).
 * QUIEN LO USA: este archivo y controllers/votos.controller.ts (IP del cliente).
 */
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

/** [CIDR] ipv4ANumero: '192.168.1.40' => BigInt de 32 bits (cada octeto desplaza 8 bits). */
const ipv4ANumero = (ip: string): bigint =>
  ip.split('.').reduce((acc, octeto) => (acc << 8n) | BigInt(Number(octeto)), 0n);

/**
 * [CIDR] ipv6ANumero: IPv6 => BigInt de 128 bits (8 grupos de 16 bits).
 * COMO FUNCIONA: 1) si termina en IPv4 la pasa a 2 grupos hex 2) expande '::' con grupos de ceros 3) acumula 16 bits por grupo.
 */
const ipv6ANumero = (ip: string): bigint => {
  // [CIDR] si termina en IPv4 (ej ::1.2.3.4) se pasa a dos grupos hexadecimales
  let texto = ip;
  const finalV4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(texto);
  if (finalV4?.[1]) {
    const n = ipv4ANumero(finalV4[1]);
    texto = texto.replace(finalV4[1], `${(n >> 16n).toString(16)}:${(n & 0xffffn).toString(16)}`);
  }
  // [CIDR] '::' abrevia un bloque de grupos en cero: se rellena hasta completar 8 grupos
  const [izquierda = '', derecha] = texto.split('::');
  const gruposIzq = izquierda ? izquierda.split(':') : [];
  const gruposDer = derecha ? derecha.split(':') : [];
  const relleno = derecha === undefined ? [] : Array<string>(8 - gruposIzq.length - gruposDer.length).fill('0');
  return [...gruposIzq, ...relleno, ...gruposDer].reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || '0', 16)), 0n);
};

/** [CIDR] aNumero: normaliza y convierte una IP a IpNumerica; devuelve null si no es IPv4 ni IPv6 valida. */
const aNumero = (ip: string): IpNumerica | null => {
  const limpia = normalizarIp(ip);
  if (isIPv4(limpia)) return { version: 4, valor: ipv4ANumero(limpia) };
  if (isIPv6(limpia)) return { version: 6, valor: ipv6ANumero(limpia) };
  return null;
};

/** [CIDR] RangoCidr: una red (IP base) y cuantos bits iniciales (prefijo) deben coincidir. */
interface RangoCidr {
  red: IpNumerica;
  prefijo: number;
}

/**
 * [CIDR] parsearCidr: '192.168.1.0/24' => { red, prefijo }; null si es invalido.
 * COMO FUNCIONA: 1) separa IP y prefijo 2) la IP debe ser valida 3) sin prefijo se asume /32 (IPv4) o /128 (IPv6)
 *   4) el prefijo debe ser entero entre 0 y el maximo, solo digitos.
 */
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

/**
 * [CIDR] [VALIDACION] esCidrValido: true si el texto es un CIDR o una IP valida.
 * QUIEN LO USA: `crearEncuestaSchema` (schemas/index.ts) para validar `redes_permitidas`.
 */
// [CIDR] [VALIDACION] true si el texto es un CIDR o IP valida
export const esCidrValido = (cidr: string): boolean => parsearCidr(cidr) !== null;

/**
 * [CIDR] mascara: BigInt con `prefijo` unos a la izquierda dentro de `bits` bits (ej: /24 en 32 => 0xFFFFFF00).
 * RECIBE: bits totales (32 o 128), prefijo. El caso prefijo 0 devuelve 0 (coincide con todo).
 */
const mascara = (bits: number, prefijo: number): bigint => {
  const total = BigInt(bits);
  const p = BigInt(prefijo);
  return p === 0n ? 0n : ((1n << p) - 1n) << (total - p);
};

/**
 * [CIDR] ipEnCidr: true si la IP pertenece al rango CIDR.
 * COMO FUNCIONA: 1) ambos a numero (si alguno es invalido o de otra version => false)
 *   2) mascara segun el prefijo 3) compara (ip & m) con (red & m).
 * RECIBE: ip, cidr. DEVUELVE: boolean.
 */
// [CIDR] true si la IP pertenece al rango
export const ipEnCidr = (ip: string, cidr: string): boolean => {
  const direccion = aNumero(ip);
  const rango = parsearCidr(cidr);
  if (!direccion || !rango || direccion.version !== rango.red.version) return false;
  const m = mascara(direccion.version === 4 ? 32 : 128, rango.prefijo);
  return (direccion.valor & m) === (rango.red.valor & m);
};

/**
 * [CIDR] ipEnAlgunCidr: true si la IP pertenece a CUALQUIERA de los rangos (lista vacia => false).
 * QUIEN LO USA: VotosService con env.cidrBloqueados (bloqueo global) y con encuesta.redes_permitidas.
 */
export const ipEnAlgunCidr = (ip: string, rangos: readonly string[]): boolean => rangos.some((c) => ipEnCidr(ip, c));

/**
 * [ANTI-FRAUDE] segmentoDeRed: texto que identifica la red de la IP: /24 en IPv4 y /64 en IPv6.
 * Se hashea (hashConSal) y se guarda en votos.red_hash para contar votos por red en la ultima hora.
 * RECIBE: ip. DEVUELVE: 'v4:<hex>/24', 'v6:<hex>/64' o 'desconocida'.
 * SI QUIERES CAMBIAR: el tamanio del segmento -> los desplazamientos (>> 8n / >> 64n) y sufijos de abajo.
 */
// [ANTI-FRAUDE] segmento de red de la IP: /24 en IPv4 y /64 en IPv6 (para detectar rafagas desde una misma red)
export const segmentoDeRed = (ip: string): string => {
  const direccion = aNumero(ip);
  if (!direccion) return 'desconocida';
  if (direccion.version === 4) return `v4:${(direccion.valor >> 8n).toString(16)}/24`;
  return `v6:${(direccion.valor >> 64n).toString(16)}/64`;
};
