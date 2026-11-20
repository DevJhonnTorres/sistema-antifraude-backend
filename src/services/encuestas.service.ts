// =====================================================================
// [SERVICIO] [PROPIEDAD DEL RECURSO] Encuestas: listar, crear, abrir/cerrar, eliminar y resultados
//
// QUE HACE: reglas de negocio de las encuestas: que ve el votante, que ve cada
//   admin, quien puede tocar que encuesta y como se arman los resultados.
// COMO FUNCIONA:
//   1) Los metodos "publicos" devuelven solo encuestas activas y sin datos
//      internos (aPublica quita duenio, redes y version).
//   2) Los metodos de admin reciben el `UsuarioAutenticado` y consultan
//      domain/permisos.ts para decidir (RBAC + propiedad del recurso).
//   3) crear usa una transaccion; cambiarEstado usa bloqueo optimista.
//   4) Cada accion exitosa (o conflicto) se audita con auditoria.registrar.
// QUIEN LO USA: rutas /encuestas y /admin/encuestas -> encuestas.controller.ts
//   -> este servicio -> EncuestasRepositorio. Ademas el middleware
//   crearCargarEncuestaPropia (middlewares/autenticacion.ts) llama
//   `obtenerConPermiso`.
// SI QUIERES CAMBIAR ALGO:
//   - Para mostrar un campo nuevo al votante (ej. `nombre`) -> agregalo a la
//     interfaz `EncuestaPublica` y a la funcion `aPublica` de este archivo, y
//     TAMBIEN a frontend/src/types/api.ts (EncuestaPublica) y la vista que lo
//     pinte (ej. frontend/src/views/EncuestasView.vue). Hoy `aPublica` NO
//     incluye `nombre`.
//   - Para guardar un campo nuevo al crear -> repositories/encuestas.repository.ts:crear
//     y schemas/index.ts:crearEncuestaSchema; aqui `crear` ya pasa `datos`
//     completo al repositorio.
//   - Para auditar mas datos al crear/cerrar/eliminar -> edita el `detalle`
//     del `auditoria.registrar` correspondiente.
//   - Para dar un permiso nuevo sobre encuestas -> domain/permisos.ts (ver la
//     receta de roles/permisos en GUIA-DE-CAMBIOS.md).
// =====================================================================
import type { EncuestasRepo, Transaccionador } from '../domain/puertos.js';
import type { EncuestaConPreguntas, NuevaEncuesta, UsuarioAutenticado } from '../domain/tipos.js';
import { puedeSobreEncuesta, tienePermiso, type Permiso } from '../domain/permisos.js';
import { conflicto, noEncontrado, prohibido } from '../utils/AppError.js';
import type { AuditoriaService } from './auditoria.service.js';

/**
 * [TIPOS] EncuestaPublica: lo que ve el votante, sin datos internos (duenio, redes, version).
 * SI QUIERES CAMBIAR: agrega el campo aqui, en `aPublica` y en frontend/src/types/api.ts (EncuestaPublica).
 */
export interface EncuestaPublica {
  id: string;
  titulo: string;
  descripcion: string;
  created_at: Date;
  preguntas: { id: string; texto: string; opciones: string[]; orden: number }[];
}

/**
 * [TABULACION] ResultadosEncuesta: forma de la respuesta de GET /api/admin/encuestas/:id/resultados.
 * SI QUIERES CAMBIAR: lo arma `EncuestasService.resultados`; el front la espera en frontend/src/types/api.ts (ResultadosEncuesta).
 */
export interface ResultadosEncuesta {
  id: string;
  titulo: string;
  total_votos: number;
  preguntas: { id: string; texto: string; conteo: Record<string, number> }[];
}

// [SERVICIO] aPublica: convierte una encuesta completa en la version segura para el votante (copia solo campos permitidos)
const aPublica = (e: EncuestaConPreguntas): EncuestaPublica => ({
  id: e.id,
  titulo: e.titulo,
  descripcion: e.descripcion,
  created_at: e.created_at,
  preguntas: e.preguntas.map(({ id, texto, opciones, orden }) => ({ id, texto, opciones, orden })),
});

/**
 * [SERVICIO] EncuestasService: reglas de negocio de las encuestas.
 * COMO FUNCIONA: 1) recibe el repositorio (puerto EncuestasRepo), el Transaccionador y AuditoriaService.
 *   2) se crea en contenedor.ts.
 * RECIBE: EncuestasRepo, Transaccionador, AuditoriaService / DEVUELVE: instancia.
 * SI QUIERES CAMBIAR: el cableado esta en contenedor.ts.
 */
export class EncuestasService {
  constructor(
    private readonly repo: EncuestasRepo,
    private readonly tx: Transaccionador,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * [SERVICIO] listarPublicas: encuestas activas para el votante.
   * COMO FUNCIONA: 1) pide al repositorio solo las activas. 2) las pasa por aPublica (sin datos internos).
   * RECIBE: nada / DEVUELVE: EncuestaPublica[]. Ruta: GET /api/encuestas.
   * SI QUIERES CAMBIAR: que campos salen -> aPublica en este archivo.
   */
  async listarPublicas(): Promise<EncuestaPublica[]> {
    return (await this.repo.listar({ soloActivas: true })).map(aPublica);
  }

  /**
   * [SERVICIO] obtenerPublica: una encuesta activa para el votante.
   * COMO FUNCIONA: busca con soloActiva: true; una cerrada se trata como inexistente.
   * RECIBE: id uuid / DEVUELVE: EncuestaPublica / LANZA: 404 NO_ENCONTRADO. Ruta: GET /api/encuestas/:id.
   */
  async obtenerPublica(id: string): Promise<EncuestaPublica> {
    const encuesta = await this.repo.buscarPorId(id, { soloActiva: true });
    if (!encuesta) throw noEncontrado('Encuesta no encontrada');
    return aPublica(encuesta);
  }

  /**
   * [PROPIEDAD DEL RECURSO] listarParaAdmin: las encuestas que este usuario puede ver en el panel.
   * COMO FUNCIONA: 1) si su rol tiene el permiso 'encuestas:todas' (superadmin, auditor) lista todas.
   *   2) si no (admin), filtra por creado_por = su id. Un admin normal solo ve SUS encuestas.
   * RECIBE: UsuarioAutenticado / DEVUELVE: EncuestaConPreguntas[] (incluye activa, version, redes, total de votos).
   * Ruta: GET /api/admin/encuestas.
   * SI QUIERES CAMBIAR: la matriz de permisos esta en domain/permisos.ts.
   */
  listarParaAdmin(usuario: UsuarioAutenticado): Promise<EncuestaConPreguntas[]> {
    return tienePermiso(usuario.rol, 'encuestas:todas')
      ? this.repo.listar({})
      : this.repo.listar({ creadoPor: usuario.id });
  }

  /**
   * [PROPIEDAD DEL RECURSO] obtenerConPermiso: carga la encuesta y valida que el usuario pueda hacer <permiso> sobre ella.
   * COMO FUNCIONA: 1) busca la encuesta (404 si no existe). 2) puedeSobreEncuesta revisa rol + duenio.
   *   3) si no puede: si al menos puede LEERLA responde 403 (sabe que existe pero no puede hacer eso, ej. el auditor
   *   intentando editar); si ni leerla puede, responde 404 para no revelar que existe.
   * RECIBE: id, UsuarioAutenticado, Permiso / DEVUELVE: EncuestaConPreguntas.
   * LANZA: 404 NO_ENCONTRADO, 403 PROHIBIDO.
   * SI QUIERES CAMBIAR: lo usa el middleware crearCargarEncuestaPropia (middlewares/autenticacion.ts); la regla, domain/permisos.ts:puedeSobreEncuesta.
   */
  async obtenerConPermiso(id: string, usuario: UsuarioAutenticado, permiso: Permiso): Promise<EncuestaConPreguntas> {
    const encuesta = await this.repo.buscarPorId(id);
    if (!encuesta) throw noEncontrado('Encuesta no encontrada');
    if (!puedeSobreEncuesta(usuario, encuesta, permiso)) {
      if (puedeSobreEncuesta(usuario, encuesta, 'encuestas:leer')) throw prohibido();
      throw noEncontrado('Encuesta no encontrada');
    }
    return encuesta;
  }

  /**
   * [TRANSACCION] crear: guarda encuesta + preguntas + conteos en cero (o se guarda todo o nada).
   * COMO FUNCIONA: 1) tx.ejecutar abre la transaccion y llama repo.crear. 2) audita 'crear_encuesta'
   *   (titulo, numero de preguntas, redes). 3) vuelve a leer la encuesta ya creada para devolverla completa.
   * RECIBE: NuevaEncuesta (validada por crearEncuestaSchema), UsuarioAutenticado, ipHash / DEVUELVE: EncuestaConPreguntas.
   * LANZA: 404 NO_ENCONTRADO (solo si desaparece entre el INSERT y la lectura). Ruta: POST /api/admin/encuestas (201).
   * SI QUIERES CAMBIAR: un campo nuevo -> repositories/encuestas.repository.ts:crear.
   */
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

  /**
   * [BLOQUEO OPTIMISTA] cambiarEstado: abre o cierra una encuesta con control de version.
   * COMO FUNCIONA: 1) repo.cambiarEstado actualiza solo si la version enviada coincide. 2) si no coincide,
   *   audita 'conflicto_version' (rechazado) y lanza 409. 3) si coincide, audita 'abrir_encuesta' o 'cerrar_encuesta'
   *   y devuelve la encuesta releida (con la version nueva).
   * RECIBE: encuesta (ya cargada por el middleware), { activa, version }, UsuarioAutenticado, ipHash / DEVUELVE: EncuestaConPreguntas.
   * LANZA: 409 CONFLICTO_VERSION. Ruta: PATCH /api/admin/encuestas/:id.
   * SI QUIERES CAMBIAR: el front debe enviar la version que vio (frontend/src/stores/admin.ts).
   */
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

  /**
   * [SERVICIO] eliminar: borra la encuesta (y en cascada sus preguntas, votos y conteos) y deja constancia en la auditoria.
   * COMO FUNCIONA: 1) repo.eliminar. 2) audita 'eliminar_encuesta' con titulo y total de votos (la auditoria se conserva).
   * RECIBE: encuesta (cargada por el middleware), UsuarioAutenticado, ipHash / DEVUELVE: void. Ruta: DELETE /api/admin/encuestas/:id (204).
   */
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

  /**
   * [TABULACION] resultados: arma el conteo por pregunta y opcion de una encuesta.
   * COMO FUNCIONA: 1) lee las filas de conteo_opciones. 2) las agrupa en un Map por pregunta.
   *   3) recorre las preguntas y opciones de la encuesta para que toda opcion aparezca, con 0 si nadie la eligio.
   *   Los conteos ya vienen sumados por la transaccion del voto (no se recalculan).
   * RECIBE: encuesta (cargada por el middleware) / DEVUELVE: ResultadosEncuesta. Ruta: GET /api/admin/encuestas/:id/resultados.
   * SI QUIERES CAMBIAR: la forma de salida -> ResultadosEncuesta (aqui) y frontend/src/types/api.ts.
   */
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
