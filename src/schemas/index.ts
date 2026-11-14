// =====================================================================
// [VALIDACION] Esquemas Zod: contratos de entrada de la API
// Todo lo que llega del cliente pasa por aqui antes de tocar un servicio.
// Si algo no cumple, el errorHandler responde 400 con el detalle del campo.
// =====================================================================
import { z } from 'zod';
import { esCidrValido } from '../utils/cidr.js';

// [SEGURIDAD] [VALIDACION] texto sin < ni > para cortar intentos de XSS desde el origen
const textoSeguro = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min, `Debe tener al menos ${min} caracter(es)`)
    .max(max, `Maximo ${max} caracteres`)
    .refine((t) => !/[<>]/.test(t), 'No se permiten los caracteres < ni >');

export const idSchema = z.uuid('Identificador no valido');

// ---------------------------------------------------------------------
// [VALIDACION] [AUTENTICACION] login
// ---------------------------------------------------------------------
export const loginSchema = z.object({
  email: z.email('Correo no valido').trim().toLowerCase().max(200),
  password: z.string().min(1, 'La clave es obligatoria').max(200),
});

// ---------------------------------------------------------------------
// [VALIDACION] crear encuesta
// ---------------------------------------------------------------------
const preguntaSchema = z
  .object({
    texto: textoSeguro(1, 300),
    opciones: z.array(textoSeguro(1, 120)).min(2, 'Cada pregunta necesita al menos 2 opciones').max(20),
  })
  .refine((p) => new Set(p.opciones).size === p.opciones.length, {
    message: 'Las opciones de una pregunta no pueden repetirse',
    path: ['opciones'],
  });

export const crearEncuestaSchema = z.object({
  titulo: textoSeguro(1, 200),
  // [VALIDACION] [CAMPO NOMBRE] entre 3 y 15 caracteres, sin < ni >
  nombre: textoSeguro(3, 15),
  descripcion: z.union([textoSeguro(0, 1000), z.literal('')]).default(''),
  // [CIDR] redes desde las que se permite votar; vacio = cualquier red
  redes_permitidas: z
    .array(z.string().trim().refine(esCidrValido, 'CIDR no valido (ej: 192.168.1.0/24)'))
    .max(50)
    .default([]),
  preguntas: z.array(preguntaSchema).min(1, 'Agrega al menos una pregunta').max(50),
});

// [VALIDACION] [BLOQUEO OPTIMISTA] abrir/cerrar exige la version que el admin estaba viendo
export const cambiarEstadoSchema = z.object({
  activa: z.boolean(),
  version: z.number().int().positive(),
});

// ---------------------------------------------------------------------
// [VALIDACION] [HUELLA DIGITAL] [TOKEN DE VOTO]
// La huella es un SHA-256 en hex calculado en el navegador.
// ---------------------------------------------------------------------
const huellaSchema = z.string().regex(/^[a-f0-9]{64}$/, 'Huella de dispositivo no valida');

export const solicitarTokenSchema = z.object({
  huella: huellaSchema,
  senales: z.object({
    canvas: z.boolean(),
    webgl: z.boolean(),
    webdriver: z.boolean(),
    zonaHoraria: z.string().max(80).optional(),
  }),
});

export const votarSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Token de voto no valido'),
  huella: huellaSchema,
  respuestas: z
    .array(z.object({ pregunta_id: idSchema, opcion: z.string().max(120) }))
    .min(1, 'Faltan las respuestas')
    .max(50),
});

// ---------------------------------------------------------------------
// [VALIDACION] [AUDITORIA] filtros de la consulta
// ---------------------------------------------------------------------
export const filtroAuditoriaSchema = z.object({
  accion: z
    .string()
    .regex(/^[a-z_]{1,50}$/)
    .optional(),
  resultado: z.enum(['ok', 'rechazado', 'error']).optional(),
  limite: z.coerce.number().int().min(1).max(500).default(100),
});

export type LoginDatos = z.infer<typeof loginSchema>;
export type CrearEncuestaDatos = z.infer<typeof crearEncuestaSchema>;
export type SolicitarTokenDatos = z.infer<typeof solicitarTokenSchema>;
export type VotarDatos = z.infer<typeof votarSchema>;
