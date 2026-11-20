// =====================================================================
// [VALIDACION] [SEGURIDAD] Esquemas Zod: contratos de entrada de la API
// Todo lo que llega del cliente pasa por aqui antes de tocar un servicio.
// Si algo no cumple, el errorHandler responde 400 con el detalle del campo.
//
// QUE HACE: define con Zod la forma, los largos y los caracteres permitidos de
// cada cuerpo/parametro/consulta que acepta la API (login, crear encuesta,
// cambiar estado, token de voto, votar, filtros de auditoria).
// COMO FUNCIONA:
//   1) El controlador llama `esquema.parse(req.body)` (o `req.query`, `req.params`).
//   2) Si algo no cumple, Zod lanza ZodError; `manejadorErrores`
//      (middlewares/errores.ts) responde 400 { codigo: 'VALIDACION', detalles }.
//   3) Si cumple, el controlador recibe datos ya limpios (trim, minusculas, defaults).
//   4) Los tipos `LoginDatos`, etc. se infieren del esquema (z.infer).
// QUIEN LO USA: controllers/*.controller.ts (parse de cada peticion),
//   middlewares/autenticacion.ts (`idSchema`). Este archivo importa
//   `esCidrValido` de utils/cidr.ts. Los datos validados van a services/*.service.ts.
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar el largo permitido del nombre de la encuesta (3 a 15) ->
//     `textoSeguro(3, 15)` en `crearEncuestaSchema.nombre` Y el check SQL
//     `char_length(nombre) between 3 and 15` (documentado en src/database/migrar.ts:
//     requiere una migracion nueva migrations/00N_*.sql) Y el formulario del
//     frontend (maxLength/validacion de nombre).
//   - Para agregar un campo a la encuesta (ej. `categoria`) -> agrega la clave
//     a `crearEncuestaSchema`, el campo a `NuevaEncuesta` (domain/tipos.ts),
//     migracion nueva, y el INSERT de EncuestasRepositorio.crear.
//   - Para permitir los caracteres < y > -> quita el `.refine` de `textoSeguro`
//     (no recomendado: es la defensa contra XSS desde el origen).
//   - Para cambiar el maximo de preguntas/opciones/redes -> los `.max(...)` en
//     `crearEncuestaSchema` y `preguntaSchema`; si es en votar, tambien `votarSchema.respuestas`.
//   - Para cambiar el rango del limite de auditoria -> `filtroAuditoriaSchema.limite`
//     (hoy 1 a 500, default 100).
//   - Para agregar un esquema de un endpoint nuevo -> crealo aqui, exporta su
//     tipo con `z.infer`, y usalo en el controlador con `.parse(...)`.
// =====================================================================
import { z } from 'zod';
import { esCidrValido } from '../utils/cidr.js';

/**
 * [SEGURIDAD] [VALIDACION] textoSeguro: fabrica un esquema de texto con largo min-max y sin < ni >.
 * COMO FUNCIONA: 1) trim (quita espacios) 2) valida largo 3) rechaza los caracteres < y > (corta XSS desde el origen).
 * RECIBE: min, max. DEVUELVE: esquema Zod de string. Usado en titulo, nombre, descripcion, preguntas y opciones.
 * SI QUIERES CAMBIAR: la regla de caracteres -> el `.refine` de abajo; los largos -> en cada llamada.
 */
// [SEGURIDAD] [VALIDACION] texto sin < ni > para cortar intentos de XSS desde el origen
const textoSeguro = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min, `Debe tener al menos ${min} caracter(es)`)
    .max(max, `Maximo ${max} caracteres`)
    .refine((t) => !/[<>]/.test(t), 'No se permiten los caracteres < ni >');

/** [VALIDACION] idSchema: un UUID valido (para :id de las rutas). Usado en middlewares/autenticacion.ts y controladores. */
export const idSchema = z.uuid('Identificador no valido');

// ---------------------------------------------------------------------
// [VALIDACION] [AUTENTICACION] login
// ---------------------------------------------------------------------
/**
 * [VALIDACION] [AUTENTICACION] loginSchema: cuerpo de POST /api/auth/login.
 * email se normaliza a minusculas (la tabla administradores exige email en minusculas); la clave solo se limita en largo.
 * SI QUIERES CAMBIAR: reglas de clave minima al CREAR admins -> database/crearAdmin.ts (aqui no se exige para no revelar reglas).
 */
export const loginSchema = z.object({
  email: z.email('Correo no valido').trim().toLowerCase().max(200),
  password: z.string().min(1, 'La clave es obligatoria').max(200),
});

// ---------------------------------------------------------------------
// [VALIDACION] crear encuesta
// ---------------------------------------------------------------------
/**
 * [VALIDACION] preguntaSchema: una pregunta con 2 a 20 opciones, sin opciones repetidas.
 * SI QUIERES CAMBIAR: el minimo/maximo de opciones -> `.min(2,...)` / `.max(20)`; el texto maximo -> `textoSeguro(1, 300)`
 * (el check SQL de `preguntas.texto` tambien limita a 300).
 */
const preguntaSchema = z
  .object({
    texto: textoSeguro(1, 300),
    opciones: z.array(textoSeguro(1, 120)).min(2, 'Cada pregunta necesita al menos 2 opciones').max(20),
  })
  .refine((p) => new Set(p.opciones).size === p.opciones.length, {
    message: 'Las opciones de una pregunta no pueden repetirse',
    path: ['opciones'],
  });

/**
 * [VALIDACION] crearEncuestaSchema: cuerpo de POST /api/admin/encuestas.
 * Campos: titulo (1-200), nombre (3-15), descripcion (0-1000), redes_permitidas (CIDR, max 50), preguntas (1-50).
 * Los limites de titulo y descripcion coinciden con los checks SQL de la tabla `encuestas`.
 * SI QUIERES CAMBIAR: ver la receta en el encabezado del archivo (nombre, nuevos campos, maximos).
 */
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

/**
 * [VALIDACION] [BLOQUEO OPTIMISTA] cambiarEstadoSchema: cuerpo de abrir/cerrar una encuesta.
 * `version` debe ser la que el admin estaba viendo; si otro la cambio antes, el servicio responde 409 CONFLICTO_VERSION.
 */
// [VALIDACION] [BLOQUEO OPTIMISTA] abrir/cerrar exige la version que el admin estaba viendo
export const cambiarEstadoSchema = z.object({
  activa: z.boolean(),
  version: z.number().int().positive(),
});

// ---------------------------------------------------------------------
// [VALIDACION] [HUELLA DIGITAL] [TOKEN DE VOTO]
// La huella es un SHA-256 en hex calculado en el navegador.
// ---------------------------------------------------------------------
/** [HUELLA DIGITAL] huellaSchema: exactamente 64 caracteres hexadecimales en minuscula (un SHA-256). */
const huellaSchema = z.string().regex(/^[a-f0-9]{64}$/, 'Huella de dispositivo no valida');

/**
 * [VALIDACION] [TOKEN DE VOTO] solicitarTokenSchema: cuerpo de POST /api/encuestas/:id/token.
 * `senales` alimentan evaluarRiesgo (domain/antifraude.ts); si agregas una senal, agregala tambien alli y en el frontend.
 */
export const solicitarTokenSchema = z.object({
  huella: huellaSchema,
  senales: z.object({
    canvas: z.boolean(),
    webgl: z.boolean(),
    webdriver: z.boolean(),
    zonaHoraria: z.string().max(80).optional(),
  }),
});

/**
 * [VALIDACION] [TOKEN DE VOTO] votarSchema: cuerpo de POST /api/encuestas/:id/votar.
 * El token debe tener 43 caracteres base64url (= tokenAleatorio(32) de utils/hash.ts); respuestas 1 a 50 con pregunta_id UUID.
 */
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
/**
 * [VALIDACION] [AUDITORIA] filtroAuditoriaSchema: query string de GET /api/admin/auditoria.
 * `accion` solo letras minusculas y _ (evita inyeccion); `resultado` ok|rechazado|error; `limite` 1-500 (default 100,
 * z.coerce convierte el texto de la URL a numero).
 * SI QUIERES CAMBIAR: un filtro nuevo -> agregalo aqui, a `FiltroAuditoria` (domain/tipos.ts) y a AuditoriaRepositorio.listar.
 */
export const filtroAuditoriaSchema = z.object({
  accion: z
    .string()
    .regex(/^[a-z_]{1,50}$/)
    .optional(),
  resultado: z.enum(['ok', 'rechazado', 'error']).optional(),
  limite: z.coerce.number().int().min(1).max(500).default(100),
});

/** [TIPOS] datos ya validados de cada esquema (inferidos con z.infer; se mantienen sincronizados solos). */
export type LoginDatos = z.infer<typeof loginSchema>;
export type CrearEncuestaDatos = z.infer<typeof crearEncuestaSchema>;
export type SolicitarTokenDatos = z.infer<typeof solicitarTokenSchema>;
export type VotarDatos = z.infer<typeof votarSchema>;
