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
// =====================================================================
import type { EncuestasRepo, TokensVotoRepo, Transaccionador, VotosRepo } from '../domain/puertos.js';
import type { EncuestaConPreguntas } from '../domain/tipos.js';
import { evaluarRiesgo, validarRespuestas, type SenalesCliente } from '../domain/antifraude.js';
import { codigoPg } from '../config/db.js';
import { AppError, conflicto, noEncontrado, prohibido } from '../utils/AppError.js';
import { ipEnAlgunCidr, segmentoDeRed } from '../utils/cidr.js';
import { hashConSal, hashHuella, sha256, tokenAleatorio } from '../utils/hash.js';
import type { AuditoriaService } from './auditoria.service.js';

// [TIPOS] datos del cliente que arma el controlador a partir de la peticion
export interface ClienteVotante {
  ip: string;
  ipHash: string;
  userAgent: string;
}

export interface ConfigVotos {
  minutosToken: number;
  umbralRiesgo: number;
  maxVotosPorRedHora: number;
  cidrBloqueados: readonly string[];
}

export class VotosService {
  constructor(
    private readonly encuestas: EncuestasRepo,
    private readonly votos: VotosRepo,
    private readonly tokens: TokensVotoRepo,
    private readonly tx: Transaccionador,
    private readonly auditoria: AuditoriaService,
    private readonly config: ConfigVotos,
  ) {}

  // ---------------------------------------------------------------------
  // [TOKEN DE VOTO] PASO 1
  // ---------------------------------------------------------------------
  async solicitarToken(
    encuestaId: string,
    datos: { huella: string; senales: SenalesCliente },
    cliente: ClienteVotante,
  ): Promise<{ token: string; venceEn: string }> {
    const encuesta = await this.encuestaActiva(encuestaId);
    const huellaHash = hashHuella(datos.huella);
    const rechazar = this.rechazador('solicitar_token', encuestaId, huellaHash, cliente);

    // [CIDR] validacion de red
    this.validarRed(encuesta, cliente, rechazar);

    // [HUELLA DIGITAL] este dispositivo ya voto?
    if (await this.votos.existeHuella(encuestaId, huellaHash)) {
      rechazar('Este dispositivo ya voto en esta encuesta', 409, 'YA_VOTO');
    }

    // [ANTI-FRAUDE] puntaje de riesgo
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

  // ---------------------------------------------------------------------
  // [TRANSACCION] [TABULACION] PASO 2: registrar el voto
  // ---------------------------------------------------------------------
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

  private async encuestaActiva(id: string): Promise<EncuestaConPreguntas> {
    const encuesta = await this.encuestas.buscarPorId(id, { soloActiva: true });
    if (!encuesta) throw noEncontrado('Encuesta no encontrada o cerrada');
    return encuesta;
  }

  // [CIDR] redes bloqueadas globalmente y redes permitidas por la encuesta
  private validarRed(encuesta: EncuestaConPreguntas, cliente: ClienteVotante, rechazar: Rechazador): void {
    if (ipEnAlgunCidr(cliente.ip, this.config.cidrBloqueados)) {
      rechazar('Tu red no tiene permitido votar', 403, 'RED_BLOQUEADA');
    }
    if (encuesta.redes_permitidas.length > 0 && !ipEnAlgunCidr(cliente.ip, encuesta.redes_permitidas)) {
      rechazar('Esta encuesta solo acepta votos desde redes autorizadas', 403, 'RED_NO_PERMITIDA');
    }
  }

  // [AUDITORIA] todo rechazo queda registrado con su motivo antes de responder el error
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

type Rechazador = (mensaje: string, status: number, codigo: string, extra?: Record<string, unknown>) => never;
