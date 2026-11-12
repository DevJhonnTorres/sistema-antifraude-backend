// =====================================================================
// [SERVICIO] Encuestas: listar, crear, abrir/cerrar, eliminar y resultados
// =====================================================================
import type { EncuestasRepo, Transaccionador } from '../domain/puertos.js';
import type { EncuestaConPreguntas, NuevaEncuesta, UsuarioAutenticado } from '../domain/tipos.js';
import { puedeSobreEncuesta, tienePermiso, type Permiso } from '../domain/permisos.js';
import { conflicto, noEncontrado, prohibido } from '../utils/AppError.js';
import type { AuditoriaService } from './auditoria.service.js';

// [TIPOS] lo que ve el votante: sin datos internos (duenio, redes, version)
export interface EncuestaPublica {
  id: string;
  titulo: string;
  descripcion: string;
  created_at: Date;
  preguntas: { id: string; texto: string; opciones: string[]; orden: number }[];
}

export interface ResultadosEncuesta {
  id: string;
  titulo: string;
  total_votos: number;
  preguntas: { id: string; texto: string; conteo: Record<string, number> }[];
}

const aPublica = (e: EncuestaConPreguntas): EncuestaPublica => ({
  id: e.id,
  titulo: e.titulo,
  descripcion: e.descripcion,
  created_at: e.created_at,
  preguntas: e.preguntas.map(({ id, texto, opciones, orden }) => ({ id, texto, opciones, orden })),
});

export class EncuestasService {
  constructor(
    private readonly repo: EncuestasRepo,
    private readonly tx: Transaccionador,
    private readonly auditoria: AuditoriaService,
  ) {}

  // [SERVICIO] publico: solo encuestas activas
  async listarPublicas(): Promise<EncuestaPublica[]> {
    return (await this.repo.listar({ soloActivas: true })).map(aPublica);
  }

  async obtenerPublica(id: string): Promise<EncuestaPublica> {
    const encuesta = await this.repo.buscarPorId(id, { soloActiva: true });
    if (!encuesta) throw noEncontrado('Encuesta no encontrada');
    return aPublica(encuesta);
  }

  // [PROPIEDAD DEL RECURSO] un admin normal solo ve SUS encuestas
  listarParaAdmin(usuario: UsuarioAutenticado): Promise<EncuestaConPreguntas[]> {
    return tienePermiso(usuario.rol, 'encuestas:todas')
      ? this.repo.listar({})
      : this.repo.listar({ creadoPor: usuario.id });
  }

  // ---------------------------------------------------------------------
  // [PROPIEDAD DEL RECURSO] carga la encuesta y valida que el usuario pueda
  // hacer <permiso> sobre ella. Lo usa el middleware cargarEncuestaPropia.
  // Responde 404 (no 403) si no es suya, para no revelar que existe.
  // ---------------------------------------------------------------------
  async obtenerConPermiso(id: string, usuario: UsuarioAutenticado, permiso: Permiso): Promise<EncuestaConPreguntas> {
    const encuesta = await this.repo.buscarPorId(id);
    if (!encuesta) throw noEncontrado('Encuesta no encontrada');
    if (!puedeSobreEncuesta(usuario, encuesta, permiso)) {
      if (puedeSobreEncuesta(usuario, encuesta, 'encuestas:leer')) throw prohibido();
      throw noEncontrado('Encuesta no encontrada');
    }
    return encuesta;
  }

  // [TRANSACCION] crear encuesta + preguntas + conteos: o se guarda todo o nada
  async crear(datos: NuevaEncuesta, usuario: UsuarioAutenticado, ipHash: string): Promise<EncuestaConPreguntas> {
    const id = await this.tx.ejecutar((tx) => this.repo.crear(tx, datos, usuario.id));
    this.auditoria.registrar({
      accion: 'crear_encuesta',
      entidad: 'encuesta',
      entidadId: id,
      actor: usuario.rol,
      actorId: usuario.id,
      ipHash,
      detalle: { titulo: datos.titulo, preguntas: datos.preguntas.length, redes_permitidas: datos.redes_permitidas },
    });
    const creada = await this.repo.buscarPorId(id);
    if (!creada) throw noEncontrado('Encuesta no encontrada');
    return creada;
  }

  // [BLOQUEO OPTIMISTA] abrir/cerrar con control de version
  async cambiarEstado(
    encuesta: EncuestaConPreguntas,
    { activa, version }: { activa: boolean; version: number },
    usuario: UsuarioAutenticado,
    ipHash: string,
  ): Promise<EncuestaConPreguntas> {
    const actualizada = await this.repo.cambiarEstado(encuesta.id, activa, version);
    if (!actualizada) {
      this.auditoria.registrar({
        accion: 'conflicto_version',
        entidad: 'encuesta',
        entidadId: encuesta.id,
        actor: usuario.rol,
        actorId: usuario.id,
        ipHash,
        resultado: 'rechazado',
        detalle: { version_enviada: version, version_actual: encuesta.version },
      });
      throw conflicto(
        'Otro administrador modifico esta encuesta. Recarga para ver la version actual',
        'CONFLICTO_VERSION',
      );
    }
    this.auditoria.registrar({
      accion: activa ? 'abrir_encuesta' : 'cerrar_encuesta',
      entidad: 'encuesta',
      entidadId: encuesta.id,
      actor: usuario.rol,
      actorId: usuario.id,
      ipHash,
    });
    const nueva = await this.repo.buscarPorId(encuesta.id);
    if (!nueva) throw noEncontrado('Encuesta no encontrada');
    return nueva;
  }

  async eliminar(encuesta: EncuestaConPreguntas, usuario: UsuarioAutenticado, ipHash: string): Promise<void> {
    await this.repo.eliminar(encuesta.id);
    this.auditoria.registrar({
      accion: 'eliminar_encuesta',
      entidad: 'encuesta',
      entidadId: encuesta.id,
      actor: usuario.rol,
      actorId: usuario.id,
      ipHash,
      detalle: { titulo: encuesta.titulo, total_votos: encuesta.total_votos },
    });
  }

  // [TABULACION] los conteos ya vienen sumados por la transaccion del voto
  async resultados(encuesta: EncuestaConPreguntas): Promise<ResultadosEncuesta> {
    const filas = await this.repo.conteoPorOpcion(encuesta.id);
    const porPregunta = new Map<string, Map<string, number>>();
    for (const f of filas) {
      const mapa = porPregunta.get(f.pregunta_id) ?? new Map<string, number>();
      mapa.set(f.opcion, f.total);
      porPregunta.set(f.pregunta_id, mapa);
    }
    return {
      id: encuesta.id,
      titulo: encuesta.titulo,
      total_votos: encuesta.total_votos,
      preguntas: encuesta.preguntas.map((p) => ({
        id: p.id,
        texto: p.texto,
        conteo: Object.fromEntries(p.opciones.map((o) => [o, porPregunta.get(p.id)?.get(o) ?? 0])),
      })),
    };
  }
}
