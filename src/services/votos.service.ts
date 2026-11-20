// =====================================================================
// [SERVICIO] [ANTI-FRAUDE] Flujo del voto en dos pasos
//
// PASO 1 - solicitarToken:
//   [CIDR] la IP debe estar en las redes permitidas y fuera de las bloqueadas
//   [HUELLA DIGITAL] la huella del dispositivo no puede haber votado ya
//   [ANTI-FRAUDE] puntaje de riesgo (bots, rafagas desde la misma red)
//   [TOKEN DE VOTO] si todo esta bien, se entrega un token de UN solo uso
//
// PASO 2 - votar (transaccion SERIALIZABLE):
//   [BLOQUEO PESIMISTA] se bloquea el token (FOR UPDATE) y se marca usado
//   [TABULACION] se suma el voto a la encuesta y a cada opcion
//   Si dos votos chocan, PostgreSQL aborta uno y se reintenta solo.
//
// QUE HACE: decide si alguien puede votar (paso 1, entrega un token de un solo
//   uso) y registra el voto de forma atomica (paso 2). Aqui viven las reglas
//   del proyecto #18: CIDR, huella unica, puntaje de riesgo y tabulacion.
// COMO FUNCIONA:
//   1) solicitarToken: busca la encuesta activa -> valida red (CIDR) -> revisa
//      que la huella no haya votado -> calcula riesgo -> guarda el hash del
//      token con vencimiento -> audita.
//   2) votar: valida red y respuestas -> abre transaccion SERIALIZABLE ->
//      bloquea el token (FOR UPDATE), lo marca usado, suma total_votos, inserta
//      voto y respuestas y suma el conteo de cada opcion -> audita.
//   3) Todo rechazo pasa por `rechazador`: audita el motivo y lanza AppError.
// QUIEN LO USA: POST /api/encuestas/:id/token y /votar -> routes/index.ts ->
//   votos.controller.ts -> este servicio -> EncuestasRepositorio,
//   VotosRepositorio y TokensVotoRepositorio.
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar el umbral de riesgo, los votos maximos por red o la vida
//     del token -> NO se edita aqui: son variables de entorno UMBRAL_RIESGO,
//     MAX_VOTOS_POR_RED_HORA y TOKEN_VOTO_MINUTOS (config/env.ts,
//     .env.example). Llegan por `ConfigVotos` desde contenedor.ts.
//   - Para cambiar los puntos que suma cada senal sospechosa o agregar una
//     senal nueva -> domain/antifraude.ts:evaluarRiesgo (y, si la senal viene
//     del navegador, SenalesCliente, solicitarTokenSchema en schemas/index.ts y
//     frontend/src/services/huella.ts).
//   - Para cambiar la ventana de la rafaga por red (hoy 1 hora) -> edita
//     `unaHoraAtras` en `solicitarToken`.
//   - Para agregar otro motivo de rechazo -> llama `rechazar(mensaje, status,
//     codigo)` en el punto adecuado; luego anota el codigo en
//     GUIA-DE-CAMBIOS.md (tabla de errores) y, si el front lo muestra distinto,
//     en frontend/src/stores/votante.ts.
// =====================================================================
import type { EncuestasRepo, TokensVotoRepo, Transaccionador, VotosRepo } from '../domain/puertos.js';
import type { EncuestaConPreguntas } from '../domain/tipos.js';
import { evaluarRiesgo, validarRespuestas, type SenalesCliente } from '../domain/antifraude.js';
import { codigoPg } from '../config/db.js';
import { AppError, conflicto, noEncontrado, prohibido } from '../utils/AppError.js';
import { ipEnAlgunCidr, segmentoDeRed } from '../utils/cidr.js';
import { hashConSal, hashHuella, sha256, tokenAleatorio } from '../utils/hash.js';
import type { AuditoriaService } from './auditoria.service.js';

/**
 * [TIPOS] ClienteVotante: datos del cliente que arma el controlador a partir de la peticion.
 * RECIBE: ip (normalizada), ipHash (con sal), userAgent (recortado a 300 caracteres).
 * SI QUIERES CAMBIAR: lo construye controllers/votos.controller.ts:clienteDe.
 */
export interface ClienteVotante {
  ip: string;
  ipHash: string;
  userAgent: string;
}

/**
 * [ANTI-FRAUDE] ConfigVotos: parametros ajustables del flujo del voto.
 * RECIBE: minutosToken (vida del token), umbralRiesgo (>= se rechaza), maxVotosPorRedHora, cidrBloqueados (redes bloqueadas globalmente).
 * SI QUIERES CAMBIAR: los valores vienen de env.* en contenedor.ts; para uno nuevo agrega la variable en config/env.ts.
 */
export interface ConfigVotos {
  minutosToken: number;
  umbralRiesgo: number;
  maxVotosPorRedHora: number;
  cidrBloqueados: readonly string[];
}

/**
 * [SERVICIO] VotosService: flujo del voto en dos pasos con reglas anti-fraude.
 * COMO FUNCIONA: 1) recibe tres repositorios (encuestas, votos, tokens), el Transaccionador, la auditoria y ConfigVotos.
 *   2) se crea en contenedor.ts.
 * RECIBE: puertos EncuestasRepo, VotosRepo, TokensVotoRepo, Transaccionador, AuditoriaService, ConfigVotos / DEVUELVE: instancia.
 * SI QUIERES CAMBIAR: el cableado esta en contenedor.ts.
 */
export class VotosService {
  constructor(
    private readonly encuestas: EncuestasRepo,
    private readonly votos: VotosRepo,
    private readonly tokens: TokensVotoRepo,
    private readonly tx: Transaccionador,
    private readonly auditoria: AuditoriaService,
    private readonly config: ConfigVotos,
  ) {}

  /**
   * [TOKEN DE VOTO] solicitarToken (PASO 1): valida al votante y le entrega un token de un solo uso.
   * COMO FUNCIONA: 1) la encuesta debe existir y estar activa. 2) hashea la huella (con sal). 3) [CIDR] red
   *   bloqueada o fuera de las redes permitidas => rechazo. 4) [HUELLA DIGITAL] si la huella ya voto => 409.
   *   5) [ANTI-FRAUDE] evaluarRiesgo suma puntos; si llega al umbral => 403. 6) genera 256 bits aleatorios y guarda
   *   solo el hash con vencimiento. 7) audita 'solicitar_token' y devuelve el token en claro (unica vez que existe).
   * RECIBE: encuestaId, { huella, senales }, ClienteVotante / DEVUELVE: { token, venceEn (ISO) }.
   * LANZA: 404 NO_ENCONTRADO, 403 RED_BLOQUEADA, 403 RED_NO_PERMITIDA, 409 YA_VOTO, 403 RIESGO_ALTO.
   * Ruta: POST /api/encuestas/:id/token (201).
   * SI QUIERES CAMBIAR: reglas de riesgo -> domain/antifraude.ts; umbral y duracion -> config/env.ts.
   */
  async solicitarToken(
    encuestaId: string,
    datos: { huella: string; senales: SenalesCliente },
    cliente: ClienteVotante,
  ): Promise<{ token: string; venceEn: string }> {
    const encuesta = await this.encuestaActiva(encuestaId);
    const huellaHash = hashHuella(datos.huella);
    const rechazar = this.rechazador('solicitar_token', encuestaId, huellaHash, cliente);

    // [CIDR] validacion de red (bloqueo global y redes permitidas de la encuesta)
    this.validarRed(encuesta, cliente, rechazar);

    // [HUELLA DIGITAL] este dispositivo ya voto?
    if (await this.votos.existeHuella(encuestaId, huellaHash)) {
      rechazar('Este dispositivo ya voto en esta encuesta', 409, 'YA_VOTO');
    }

    // [ANTI-FRAUDE] puntaje de riesgo: redHash identifica el segmento de red (/24 o /64) sin guardar la IP
    // unaHoraAtras = ventana de la rafaga; contarRecientesPorRed cuenta votos de esa red en esa ventana
    const redHash = hashConSal(`red:${segmentoDeRed(cliente.ip)}`);
    const unaHoraAtras = new Date(Date.now() - 60 * 60 * 1000);
    const riesgo = evaluarRiesgo({
      senales: datos.senales,
      userAgent: cliente.userAgent,
      votosRecientesDesdeRed: await this.votos.contarRecientesPorRed(encuestaId, redHash, unaHoraAtras),
      maxVotosPorRed: this.config.maxVotosPorRedHora,
    });
    if (riesgo.puntaje >= this.config.umbralRiesgo) {
      rechazar('Tu solicitud fue marcada como sospechosa y no se puede votar', 403, 'RIESGO_ALTO', {
        puntaje: riesgo.puntaje,
        motivos: riesgo.motivos,
      });
    }

    // [TOKEN DE VOTO] 256 bits aleatorios; en la base solo queda su hash
    const token = tokenAleatorio(32);
    const venceAt = new Date(Date.now() + this.config.minutosToken * 60 * 1000);
    await this.tokens.crear({
      encuestaId,
      tokenHash: sha256(token),
      huellaHash,
      ipHash: cliente.ipHash,
      puntajeRiesgo: riesgo.puntaje,
      venceAt,
    });

    this.auditoria.registrar({
      accion: 'solicitar_token',
      entidad: 'encuesta',
      entidadId: encuestaId,
      actor: 'votante',
      actorId: huellaHash.slice(0, 16),
      ipHash: cliente.ipHash,
      detalle: { puntaje_riesgo: riesgo.puntaje, motivos: riesgo.motivos },
    });
    return { token, venceEn: venceAt.toISOString() };
  }

  /**
   * [TRANSACCION] [TABULACION] votar (PASO 2): registra el voto de forma atomica.
   * COMO FUNCIONA: 1) encuesta activa + red valida. 2) [VALIDACION] validarRespuestas (cada pregunta una vez, opcion
   *   valida). 3) transaccion SERIALIZABLE con hasta 5 reintentos: bloquea el token (FOR UPDATE), comprueba que exista,
   *   no este usado, no haya vencido y sea de esta huella; lo marca usado; suma total_votos solo si la encuesta sigue
   *   activa; inserta el voto y las respuestas; suma +1 a cada opcion. 4) si algo falla, ROLLBACK de todo (el token
   *   queda sin usar). 5) audita 'votar' y devuelve el comprobante (el id del voto).
   * RECIBE: encuestaId, { token, huella, respuestas [{ pregunta_id, opcion }] }, ClienteVotante / DEVUELVE: { ok: true, comprobante }.
   * LANZA: 404 NO_ENCONTRADO, 403 RED_BLOQUEADA, 403 RED_NO_PERMITIDA, 400 RESPUESTAS_INVALIDAS, 400 TOKEN_INVALIDO,
   *   409 TOKEN_USADO, 410 TOKEN_VENCIDO, 403 PROHIBIDO (token de otro dispositivo), 409 ENCUESTA_CERRADA, 409 YA_VOTO.
   * Ruta: POST /api/encuestas/:id/votar (201).
   * SI QUIERES CAMBIAR: reintentos o aislamiento -> el segundo argumento de this.tx.ejecutar (config/db.ts define el mecanismo).
   */
  async votar(
    encuestaId: string,
    datos: { token: string; huella: string; respuestas: { pregunta_id: string; opcion: string }[] },
    cliente: ClienteVotante,
  ): Promise<{ ok: true; comprobante: string }> {
    const encuesta = await this.encuestaActiva(encuestaId);
    const huellaHash = hashHuella(datos.huella);
    const rechazar = this.rechazador('votar', encuestaId, huellaHash, cliente);

    this.validarRed(encuesta, cliente, rechazar);

    // [VALIDACION] [ANTI-FRAUDE] cada pregunta una vez y con opcion valida
    const motivo = validarRespuestas(encuesta.preguntas, datos.respuestas);
    if (motivo) rechazar(motivo, 400, 'RESPUESTAS_INVALIDAS');

    const redHash = hashConSal(`red:${segmentoDeRed(cliente.ip)}`);

    let votoId: string;
    try {
      votoId = await this.tx.ejecutar(
        async (tx) => {
          // [BLOQUEO PESIMISTA] el token queda bloqueado hasta el COMMIT
          const tokenVoto = await this.tokens.bloquearPorHash(tx, encuestaId, sha256(datos.token));
          if (!tokenVoto) throw new AppError('Token de voto no valido', 400, 'TOKEN_INVALIDO');
          if (tokenVoto.usado_at) throw conflicto('Este token de voto ya fue utilizado', 'TOKEN_USADO');
          if (tokenVoto.vence_at.getTime() <= Date.now())
            throw new AppError('El token de voto vencio, vuelve a intentarlo', 410, 'TOKEN_VENCIDO');
          if (tokenVoto.huella_hash !== huellaHash) throw prohibido('El token no corresponde a este dispositivo');

          await this.tokens.marcarUsado(tx, tokenVoto.id);

          // [TABULACION] si la encuesta se cerro mientras tanto, no se cuenta
          if (!(await this.encuestas.sumarVotoSiActiva(tx, encuestaId)))
            throw conflicto('La encuesta ya esta cerrada', 'ENCUESTA_CERRADA');

          const id = await this.votos.crear(tx, {
            encuestaId,
            tokenId: tokenVoto.id,
            huellaHash,
            ipHash: cliente.ipHash,
            redHash,
            puntajeRiesgo: tokenVoto.puntaje_riesgo,
          });
          await this.votos.guardarRespuestas(tx, id, datos.respuestas);
          for (const r of datos.respuestas) {
            if (!(await this.votos.sumarConteo(tx, r.pregunta_id, r.opcion))) {
              throw new AppError('Opcion no valida', 400, 'RESPUESTAS_INVALIDAS');
            }
          }
          return id;
        },
        { aislamiento: 'SERIALIZABLE', reintentos: 5 },
      );
    } catch (err) {
      // [ANTI-FRAUDE] unique (encuesta_id, huella_hash) => ya voto
      if (codigoPg(err) === '23505') rechazar('Este dispositivo ya voto en esta encuesta', 409, 'YA_VOTO');
      if (err instanceof AppError) rechazar(err.message, err.statusCode, err.codigo);
      throw err;
    }

    this.auditoria.registrar({
      accion: 'votar',
      entidad: 'encuesta',
      entidadId: encuestaId,
      actor: 'votante',
      actorId: huellaHash.slice(0, 16),
      ipHash: cliente.ipHash,
      detalle: { voto_id: votoId },
    });
    // [ANTI-FRAUDE] comprobante: el votante puede guardarlo como prueba de que su voto entro
    return { ok: true, comprobante: votoId };
  }

  /**
   * [SERVICIO] encuestaActiva: carga la encuesta solo si esta activa.
   * RECIBE: id / DEVUELVE: EncuestaConPreguntas / LANZA: 404 NO_ENCONTRADO ("no encontrada o cerrada").
   */
  private async encuestaActiva(id: string): Promise<EncuestaConPreguntas> {
    const encuesta = await this.encuestas.buscarPorId(id, { soloActiva: true });
    if (!encuesta) throw noEncontrado('Encuesta no encontrada o cerrada');
    return encuesta;
  }

  /**
   * [CIDR] validarRed: aplica las dos reglas de red.
   * COMO FUNCIONA: 1) si la IP cae en alguna de CIDR_BLOQUEADOS (global, config/env.ts) => 403 RED_BLOQUEADA.
   *   2) si la encuesta tiene redes_permitidas (no vacio) y la IP no cae en ninguna => 403 RED_NO_PERMITIDA.
   *   Una lista vacia de redes_permitidas significa "cualquier red".
   * RECIBE: encuesta, ClienteVotante, rechazar / DEVUELVE: void (rechazar lanza).
   * SI QUIERES CAMBIAR: el algoritmo de rangos esta en utils/cidr.ts; el formato de cada red, en schemas/index.ts (crearEncuestaSchema.redes_permitidas).
   */
  private validarRed(encuesta: EncuestaConPreguntas, cliente: ClienteVotante, rechazar: Rechazador): void {
    if (ipEnAlgunCidr(cliente.ip, this.config.cidrBloqueados)) {
      rechazar('Tu red no tiene permitido votar', 403, 'RED_BLOQUEADA');
    }
    if (encuesta.redes_permitidas.length > 0 && !ipEnAlgunCidr(cliente.ip, encuesta.redes_permitidas)) {
      rechazar('Esta encuesta solo acepta votos desde redes autorizadas', 403, 'RED_NO_PERMITIDA');
    }
  }

  /**
   * [AUDITORIA] rechazador: fabrica la funcion `rechazar` que registra el motivo y lanza el error.
   * COMO FUNCIONA: 1) la funcion devuelta audita con resultado 'rechazado' (accion, huella truncada, ipHash, motivo y codigo).
   *   2) luego lanza AppError(mensaje, status, codigo) que el manejador global convierte en la respuesta JSON.
   * RECIBE: accion ('solicitar_token' o 'votar'), encuestaId, huellaHash, ClienteVotante / DEVUELVE: Rechazador (tipo `never`).
   * SI QUIERES CAMBIAR: la forma del error esta en utils/AppError.ts y middlewares/errores.ts.
   */
  private rechazador(accion: string, encuestaId: string, huellaHash: string, cliente: ClienteVotante): Rechazador {
    return (mensaje, status, codigo, extra = {}) => {
      this.auditoria.registrar({
        accion,
        entidad: 'encuesta',
        entidadId: encuestaId,
        actor: 'votante',
        actorId: huellaHash.slice(0, 16),
        ipHash: cliente.ipHash,
        resultado: 'rechazado',
        detalle: { motivo: mensaje, codigo, ...extra },
      });
      throw new AppError(mensaje, status, codigo);
    };
  }
}

// [TIPOS] Rechazador: funcion que nunca retorna (siempre lanza AppError despues de auditar)
type Rechazador = (mensaje: string, status: number, codigo: string, extra?: Record<string, unknown>) => never;
