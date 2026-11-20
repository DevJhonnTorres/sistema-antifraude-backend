# Guía de cambios del backend

Esta guía es para quien quiere **modificar** el backend sin perderse. Cada receta dice, en orden, qué archivos y funciones tocar, qué etiqueta buscar con **Cmd + F** y cómo comprobar que quedó bien.

- Todo el código tiene etiquetas entre corchetes y **sin tildes** (por ejemplo `[CAMPO NOMBRE]`). Búscalas con Cmd + F en el editor. El índice completo está en el [README](./README.md#índice-de-etiquetas-para-buscar-con-cmd--f).
- Cada archivo empieza con un encabezado con **QUE HACE / COMO FUNCIONA / QUIEN LO USA / SI QUIERES CAMBIAR ALGO** y cada función tiene un bloque `/** ... */` con lo mismo en pequeño. Lee el encabezado del archivo antes de editarlo.
- Los comandos se ejecutan dentro de `backend/` salvo que diga `frontend/`.

---

## 1. Arquitectura en capas y recorrido de una petición

```
Navegador (frontend/src/services/api.ts)
   │  HTTP  /api/...
   ▼
app.ts ............ [CORRELATION ID] → helmet → CORS → cookies → JSON (50 kB) → /api → 404 → manejador de errores
   ▼
routes/index.ts ... [RUTAS] qué URL, qué límite, qué permiso, qué controlador
   ▼
middlewares/ ...... limitarPeticiones → autenticar (JWT + sesión vigente) → requierePermiso → cargarEncuestaPropia
   ▼
controllers/ ...... [CONTROLADOR] valida con Zod (schemas/index.ts), llama al servicio, responde. Sin reglas de negocio.
   ▼
services/ ......... [SERVICIO] reglas de negocio, transacciones, auditoría. Dependen de INTERFACES (domain/puertos.ts).
   ▼
repositories/ ..... [REPOSITORIO] [SQL] única capa que toca PostgreSQL. Consultas parametrizadas.
   ▼
PostgreSQL ........ tablas creadas por migrations/*.sql
```

Dos piezas transversales:

- **`contenedor.ts`** conecta todo: crea los repositorios con el `pool`, los inyecta en los servicios y expone `servicios`. Solo se toca cuando se **crea** un repositorio o servicio nuevo, o cuando un servicio necesita un valor de configuración nuevo.
- **`domain/`** no depende de nada: tipos (`tipos.ts`), interfaces (`puertos.ts`), permisos (`permisos.ts`), reglas anti-fraude (`antifraude.ts`) y la cadena de auditoría (`cadenaAuditoria.ts`).

### Recorrido real: un voto (`POST /api/encuestas/:id/votar`)

1. `app.ts` asigna el `x-correlation-id`, aplica seguridad y parsea el JSON.
2. `routes/index.ts`: `router.post('/encuestas/:id/votar', limiteVoto, votos.votar)`. `limiteVoto` corta con 429 si hay demasiadas peticiones desde esa IP.
3. `controllers/votos.controller.ts` → `votar`: valida el `id` (`idSchema`) y el cuerpo (`votarSchema`), arma el cliente con `clienteDe` (IP real, hash de IP, user-agent).
4. `services/votos.service.ts` → `votar`: valida red y respuestas, abre una transacción `SERIALIZABLE`, bloquea el token (`FOR UPDATE`), suma el voto y los conteos, y audita.
5. `repositories/*`: `tokensVoto.bloquearPorHash`, `encuestas.sumarVotoSiActiva`, `votos.crear`, `votos.guardarRespuestas`, `votos.sumarConteo`.
6. Si algo falla, se lanza un `AppError` (`utils/AppError.ts`) y `middlewares/errores.ts` responde `{ error, codigo, correlationId }`.

### Recorrido real: crear una encuesta (`POST /api/admin/encuestas`)

`routes/index.ts` (`autenticar` → `requierePermiso('encuestas:crear')`) → `encuestas.controller.ts:crear` (`crearEncuestaSchema`) → `EncuestasService.crear` (transacción + auditoría `crear_encuesta`) → `EncuestasRepositorio.crear` (INSERT en `encuestas`, `preguntas` y `conteo_opciones`).

---

## 2. Receta: agregar un campo nuevo a la encuesta

**Ejemplo real:** el campo `nombre` (migración `002_nombre_encuesta.sql`). Busca **`[CAMPO NOMBRE]`** con Cmd + F para ver todos los lugares donde se tocó. Abajo, el mismo camino para un campo hipotético `ubicacion`.

Orden de trabajo:

1. **Migración nueva** `migrations/003_ubicacion_encuesta.sql` (el número siguiente; el nombre debe cumplir `NNN_algo.sql`). Copia el estilo de `002_nombre_encuesta.sql`:
   ```sql
   alter table encuestas
     add column ubicacion text not null default ''
     check (char_length(ubicacion) <= 100);
   ```
   - **Nunca edites** `001` ni `002` ya aplicadas: `database/migrar.ts` compara el checksum y avisa. Crea siempre una migración nueva.
   - El `default ''` hace que las encuestas ya existentes sigan siendo válidas.
2. **Tipos** `src/domain/tipos.ts`: agrega `ubicacion: string` a `Encuesta` (lectura) y a `NuevaEncuesta` (creación).
3. **Schema Zod** `src/schemas/index.ts` → `crearEncuestaSchema`: agrega `ubicacion: textoSeguro(0, 100)` (o `.default('')` si es opcional). Mantén los límites iguales a los del `check` SQL. Búscalo cerca de `[VALIDACION] [CAMPO NOMBRE]`.
4. **Repositorio** `src/repositories/encuestas.repository.ts` → `crear`: agrega la columna y el valor al `INSERT INTO encuestas (...) VALUES (...)` (busca `[CAMPO NOMBRE]`). La lectura (`SELECT_CON_PREGUNTAS`) usa `e.*`, así que ya trae la columna sola.
5. **Servicio** `src/services/encuestas.service.ts`: `crear` ya pasa `datos` completo al repositorio, no necesita cambios. **Solo si el votante debe verlo**, agrégalo a la interfaz `EncuestaPublica` y a la función `aPublica` (hoy `aPublica` **no** incluye `nombre`). Si quieres que quede en la bitácora, agrégalo al `detalle` del `auditoria.registrar` de `crear`.
6. **Frontend**:
   - `frontend/src/types/api.ts`: agrégalo a `NuevaEncuesta` y a `EncuestaAdmin` / `EncuestaPublica` según quién lo vea (hoy `nombre` está solo en `NuevaEncuesta`).
   - `frontend/src/components/FormularioEncuesta.vue`: el objeto `nueva` (reactive), la función `enviar` (el `emit('crear', {...})` y el reinicio al final) y el `<input>` del `<template>` (busca `[CAMPO NOMBRE]`).
   - Vistas donde se muestra: `frontend/src/components/TablaEncuestas.vue` (admin), `frontend/src/views/EncuestasView.vue` y `frontend/src/views/VotarView.vue` (votante).
7. **Pruebas**: agrega un test al bloque `[VALIDACION] esquemas Zod` de `tests/unit/seguridad.test.ts` (modelo: `crear encuesta: nombre entre 3 y 15 caracteres`). Si el campo es **obligatorio**, agrégalo también al POST base `crearEncuesta` de `tests/integracion/api.test.ts`, o todas las pruebas que crean encuestas darán 400.

**Verificar:**

```bash
npm run migrar          # aplica la 003 (el log dice qué migraciones aplicó)
npm run typecheck
npm run test:unit
npm test                # integración: migra una base limpia desde la 001
cd ../frontend && npm run typecheck && npm test
```

---

## 3. Receta: agregar un endpoint nuevo

Etiqueta para Cmd + F: **`[NUEVO ENDPOINT]`** (está en `src/routes/index.ts`, dentro de `crearRutas`).

Ejemplo: `GET /api/admin/resumen` que devuelve el total de encuestas activas.

1. **Schema Zod** `src/schemas/index.ts`: solo si recibe cuerpo, query o parámetros. Exporta el schema (y su tipo con `z.infer`, como `LoginDatos`).
2. **Repositorio** `src/repositories/encuestas.repository.ts` (o el que corresponda): agrega el método con SQL **parametrizado** (`$1`, `$2`...). Si necesitas una tabla o columna nueva, primero una migración (receta 2).
3. **Puerto** `src/domain/puertos.ts`: agrega la firma del método a la interfaz (`EncuestasRepo`, `VotosRepo`...). El servicio depende de la interfaz, no de PostgreSQL.
4. **Servicio** `src/services/encuestas.service.ts`: agrega el método con la regla de negocio. Si es una acción que debe quedar registrada, llama `this.auditoria.registrar({...})` (receta 8).
5. **`contenedor.ts`**: solo si creaste un **servicio o repositorio nuevo** (instanciarlo y agregarlo a `servicios`). Un método nuevo en uno existente no requiere cambios.
6. **Controlador** `src/controllers/encuestas.controller.ts`: agrega el método dentro del objeto que devuelve `crearEncuestasController`. Valida con Zod, llama al servicio y responde. Express 5 envía los errores `async` al manejador global, no necesitas `try/catch`.
7. **Ruta** `src/routes/index.ts`: registra
   ```ts
   router.get('/admin/resumen', autenticar, requierePermiso('encuestas:leer'), encuestas.resumen);
   ```
   Orden de la cadena: `limite` → `autenticar` → `requierePermiso(...)` → `encuestaPropia(...)` (solo si la ruta lleva `:id` de una encuesta) → controlador. Agrega un comentario de ruta como los demás (método, quién puede, controlador).
8. **Frontend**: `frontend/src/types/api.ts` (tipo de la respuesta) y `frontend/src/services/api.ts` (función en `apiAdmin`, `apiVotante` o `apiAuth`). La cadena de la ruta debe coincidir exactamente con la del backend. Después, una acción en la tienda (`frontend/src/stores/admin.ts` o `encuestas.ts`) y la vista que la usa.
9. **Documentación y pruebas**: agrega la fila a la tabla "Endpoints" del `README.md` y un `test(...)` en `tests/integracion/api.test.ts` (modelo: el de `[BLOQUEO OPTIMISTA]`).

**Verificar:**

```bash
npm run typecheck
npm test
npm run dev                                      # y prueba con curl:
curl -i http://localhost:3000/api/admin/resumen  # sin token debe dar 401 NO_AUTORIZADO
```

---

## 4. Receta: agregar un permiso o un rol nuevo

### 4a. Permiso nuevo (ej. `encuestas:duplicar`)

Etiqueta: **`[ROLES Y PERMISOS]`**.

1. `src/domain/permisos.ts`: agrega `'encuestas:duplicar'` a la unión `Permiso` y a la lista de cada rol en `PERMISOS_POR_ROL` que deba tenerlo.
2. `src/routes/index.ts`: usa `requierePermiso('encuestas:duplicar')` en la ruta. Si es sobre una encuesta concreta, agrega también `encuestaPropia('encuestas:duplicar')` (revisa que sea suya, salvo roles con `encuestas:todas`).
3. **Frontend** `frontend/src/utils/permisos.ts`: es una **copia** de la matriz, solo para mostrar u ocultar botones. Agrega el permiso a su tipo `Permiso` y a su `PERMISOS_POR_ROL`. Úsalo con `auth.puede('encuestas:duplicar')` (de `frontend/src/stores/auth.ts`) en la vista. La seguridad real es la del backend.
4. Prueba: `tests/unit/seguridad.test.ts`, bloque `[ROLES Y PERMISOS]` (qué rol sí y cuál no).

### 4b. Rol nuevo (ej. `moderador`)

1. **Migración nueva** que amplíe el `check` de `administradores.rol` (la 001 lo limita a `superadmin`, `admin`, `auditor`):
   ```sql
   alter table administradores drop constraint administradores_rol_check;
   alter table administradores add constraint administradores_rol_check
     check (rol in ('superadmin', 'admin', 'auditor', 'moderador'));
   ```
   El nombre `administradores_rol_check` es el que PostgreSQL asigna por defecto; confírmalo con `\d administradores` en `psql` antes de aplicar.
2. `src/domain/tipos.ts`: agrega `'moderador'` a `Rol` **y** a `ActorAuditoria` (los servicios pasan `actor: usuario.rol` a la auditoría).
3. `src/domain/permisos.ts`: agrega la entrada `moderador: [...]` en `PERMISOS_POR_ROL`. Es un `Record<Rol, ...>`, así que `npm run typecheck` te avisa si falta.
4. `src/utils/jwt.ts`: agrega el rol al `z.enum([...])` de `esquemaPayload`; si no, sus tokens se rechazan como inválidos.
5. `src/database/crearAdmin.ts`: agrega el rol al `z.enum([...])` y al texto de uso.
6. **Frontend**: `frontend/src/types/api.ts` (`Rol`) y `frontend/src/utils/permisos.ts` (`PERMISOS_POR_ROL` y `NOMBRE_ROL`, que son `Record<Rol, ...>`).
7. Actualiza la tabla de roles del `README.md`.

**Verificar:**

```bash
npm run migrar
npm run typecheck && npm run test:unit
npm run crear-admin -- mod@correo.com UnaClaveLarga123 moderador "Nombre Moderador"
cd ../frontend && npm run typecheck
```

---

## 5. Receta: cambiar la duración de los tokens

Las tres duraciones son **variables de entorno**; no se editan en el código. Etiquetas: **`[TOKEN ACCESO]`**, **`[TOKEN REFRESCO]`**, **`[TOKEN DE VOTO]`**.

| Qué | Variable | Valor por defecto | Quién la lee |
| --- | --- | --- | --- |
| Access token (JWT) | `ACCESS_TOKEN_MINUTOS` | 15 | `utils/jwt.ts` → `firmarAccessToken` |
| Refresh token y cookie | `REFRESH_TOKEN_DIAS` | 7 | `contenedor.ts` → `AuthService` → `venceRefresh` |
| Token de voto | `TOKEN_VOTO_MINUTOS` | 10 | `contenedor.ts` → `ConfigVotos.minutosToken` → `VotosService.solicitarToken` |

Pasos:

1. Cambia el valor en tu `.env` (plantilla: `.env.example`). Si usas Vercel, cámbialo también en las variables de entorno del proyecto.
2. Reinicia `npm run dev`. El esquema `esquemaEnv` de `src/config/env.ts` exige enteros positivos.
3. **Frontend:** no hay que tocar nada para el access token. El front lee `expiraEn` de la respuesta y renueva con la cookie un poco antes (`margenMs` en `frontend/src/stores/auth.ts`).

Detalles que conviene saber:

- Si cambias el **largo** del token de voto (`tokenAleatorio(32)` en `VotosService.solicitarToken`), actualiza también la expresión regular de 43 caracteres en `votarSchema` (`src/schemas/index.ts`).
- La limpieza de vencidos (`tokensVoto.eliminarVencidos`: 1 hora de gracia; `sesiones.eliminarVencidas`: 1 día) corre cada 15 minutos desde `server.ts`.

**Verificar:** inicia sesión y comprueba `expiraEn` de la respuesta de `POST /api/auth/login` (milisegundos epoch; debe ser ahora + el valor nuevo). Para el token de voto, mira `venceEn` de `POST /api/encuestas/:id/token`.

---

## 6. Receta: cambiar las reglas anti-fraude

Etiquetas: **`[ANTI-FRAUDE]`**, **`[HUELLA DIGITAL]`**.

| Qué quieres cambiar | Dónde |
| --- | --- |
| **Umbral** de rechazo (hoy 60) | Variable `UMBRAL_RIESGO` (1 a 100) en `.env`; la lee `VotosService.solicitarToken` vía `ConfigVotos` |
| **Votos máximos por red por hora** (hoy 30) | Variable `MAX_VOTOS_POR_RED_HORA` en `.env` |
| **Ventana de la ráfaga** (hoy 1 hora) | `unaHoraAtras` en `solicitarToken` (`src/services/votos.service.ts`) |
| **Puntos por señal** | `evaluarRiesgo` en `src/domain/antifraude.ts` |
| **User-agents considerados bots** | La expresión regular `UA_AUTOMATIZADO` en `src/domain/antifraude.ts` |

Puntos actuales de `evaluarRiesgo` (el total se limita a 100): `webdriver` 60, sin canvas 20, sin WebGL 20, sin user-agent 30, user-agent automatizado 60, ráfaga desde la misma red 50.

Cuidado: con el umbral por defecto (60), **una sola señal de `webdriver` ya rechaza**. Si subes el umbral a más de 60, un navegador automatizado sin otras señales pasaría.

**Agregar una señal nueva que reporte el navegador** (ej. `idioma`):

1. `src/domain/antifraude.ts`: agrega el campo a `SenalesCliente` y una línea `sumar(puntos, 'motivo')` en `evaluarRiesgo`.
2. `src/schemas/index.ts` → `solicitarTokenSchema.senales`: agrega el campo con su tipo.
3. Frontend: `frontend/src/types/api.ts` (`SenalesCliente`) y `frontend/src/services/huella.ts` (donde se calculan y envían las señales).
4. Pruebas: `tests/unit/antifraude.test.ts` (bloque `[ANTI-FRAUDE] evaluarRiesgo`).

Regla "un dispositivo = un voto": la garantiza el `unique (encuesta_id, huella_hash)` de la migración 001. Quitarla exige una migración nueva y revisar el manejo del error `23505` en `VotosService.votar`.

**Verificar:**

```bash
npm run test:unit      # antifraude.test.ts valida los puntajes
npm test               # el test '[ANTI-FRAUDE] un navegador automatizado es rechazado por riesgo'
```

En `tests/integracion/preparar.ts` se fija `MAX_VOTOS_POR_RED_HORA=1000` para que las pruebas no choquen con la ráfaga; si pruebas esa regla, cambia ese valor allí.

---

## 7. Receta: bloquear o permitir redes (CIDR)

Etiqueta: **`[CIDR]`**. Hay dos niveles, y se evalúan en este orden (`VotosService.validarRed`):

1. **Global (bloqueo):** variable `CIDR_BLOQUEADOS` en `.env`, separada por comas (ej. `10.0.0.0/8,203.0.113.0/24`). Aplica a **todas** las encuestas; si la IP cae en alguna, responde `403 RED_BLOQUEADA`. No existe una lista global de "permitidas".
2. **Por encuesta (permiso):** campo `redes_permitidas` al crear la encuesta (en el formulario, el campo de redes separado por comas). Si la lista **no está vacía** y la IP no cae en ninguna, responde `403 RED_NO_PERMITIDA`. Lista vacía = cualquier red.

Pasos para cambiar:

- **Bloquear una red para todos:** edita `CIDR_BLOQUEADOS` en `.env` (y en Vercel) y reinicia.
- **Restringir una encuesta:** pon las redes al crearla. Hoy **no hay endpoint para editarlas después** (el `PATCH` solo cambia `activa`); si lo necesitas, sigue la receta 3 para crear uno, con `encuestaPropia('encuestas:editar')` y el repositorio `EncuestasRepositorio` (columna `redes_permitidas`).
- Formato válido: `a.b.c.d/n` o una IP suelta (equivale a `/32`; en IPv6, a `/128`). Lo valida `esCidrValido` (`src/utils/cidr.ts`) desde `crearEncuestaSchema`.
- La IP real depende de `TRUST_PROXY` (`loopback` en local, `1` en Vercel); si está mal, todas las peticiones parecen venir de la misma IP y fallan el CIDR y el límite de peticiones. En local, tu IP es `::1` o `127.0.0.1`.

**Verificar:**

```bash
npm run test:unit      # cidr.test.ts
npm test               # el test '[CIDR] encuesta restringida a 10.0.0.0/8 y red bloqueada global'
# a mano (en local TRUST_PROXY=loopback acepta X-Forwarded-For):
curl -i -X POST http://localhost:3000/api/encuestas/<ID>/token \
  -H 'Content-Type: application/json' -H 'X-Forwarded-For: 203.0.113.9' \
  -d '{"huella":"'"$(printf 'a%.0s' {1..64})"'","senales":{"canvas":true,"webgl":true,"webdriver":false}}'
```

---

## 8. Receta: agregar una acción nueva a la auditoría

Etiqueta: **`[AUDITORIA]`**.

1. En el servicio que ejecuta la acción, llama a `auditoria.registrar` (`src/services/auditoria.service.ts`). Ejemplo, en `EncuestasService`:
   ```ts
   this.auditoria.registrar({
     accion: 'editar_encuesta',
     entidad: 'encuesta',
     entidadId: encuesta.id,
     actor: usuario.rol,
     actorId: usuario.id,
     ipHash,
     detalle: { campo: 'titulo' },
   });
   ```
   - `accion` es texto libre, pero debe cumplir `^[a-z_]{1,50}$` (solo minúsculas y `_`) o no podrá filtrarse (`filtroAuditoriaSchema` en `src/schemas/index.ts`).
   - `actor` debe ser un `ActorAuditoria` (`src/domain/tipos.ts`): `superadmin`, `admin`, `auditor`, `votante`, `desconocido` o `sistema`. Para un rechazo agrega `resultado: 'rechazado'`.
   - No guardes datos sensibles en `detalle` (usa hashes, como `ipHash`).
2. El servicio debe recibir `ipHash` desde el controlador (`hashIp(req.ip ?? '')`, como en `encuestas.controller.ts`).
3. **Frontend (opcional):** agrega el nombre al arreglo `ACCIONES` de `frontend/src/components/TablaAuditoria.vue` para poder filtrarla desde el panel.
4. No hay nada que declarar en la base de datos: `accion` es una columna de texto. **No cambies** `calcularHashAuditoria` (`src/domain/cadenaAuditoria.ts`) a la ligera: invalida la verificación de los registros ya guardados.

**Verificar:**

```bash
npm run dev
# haz la acción, y luego, como superadmin o auditor:
curl -H "Authorization: Bearer <access>" 'http://localhost:3000/api/admin/auditoria?accion=editar_encuesta'
curl -H "Authorization: Bearer <access>"  http://localhost:3000/api/admin/auditoria/verificar   # "integra": true
```

El registro se escribe por una cola en segundo plano, así que puede aparecer un instante después.

---

## 9. Receta: cambiar el límite de peticiones

Etiqueta: **`[LIMITE DE PETICIONES]`**. Archivos: `src/routes/index.ts` y `src/middlewares/limitarPeticiones.ts`.

| Límite | Dónde se cambia | Valor por defecto |
| --- | --- | --- |
| Login (`limiteLogin`) | Variable `LIMITE_LOGIN_POR_MINUTO` | 10 por minuto por IP |
| Token de voto y votar (`limiteVoto`) | Variable `LIMITE_VOTOS_POR_MINUTO` | 20 por minuto por IP |
| Refresh (`limiteRefresh`) | El `max: 30` fijo en `src/routes/index.ts` | 30 por minuto por IP |
| Duración de la ventana | `ventanaMs` en `limitarPeticiones` (por defecto 60 000 ms) | 1 minuto |

- **Agregar un límite a otra ruta:** en `routes/index.ts` crea `const limiteX = limitarPeticiones({ max: 5, nombre: 'x' })` y ponlo **primero** en la cadena de esa ruta (antes de `autenticar`).
- El conteo es por `req.ip`, así que depende de `TRUST_PROXY`. Es **en memoria**: en Vercel cada instancia cuenta por separado.
- Al excederlo responde `429 LIMITE_PETICIONES` con la cabecera `Retry-After`.
- Las pruebas de integración suben ambos límites a 1000 en `tests/integracion/preparar.ts`.

**Verificar:**

```bash
for i in $(seq 1 12); do curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  http://localhost:3000/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"x@x.com","password":"mala"}'; done
# los primeros 10 dan 401 y luego 429
```

---

## 10. Receta: agregar una variable de entorno

Etiqueta: **`[CONFIGURACION]`**.

1. `src/config/env.ts`: agrégala al `esquemaEnv` con su tipo y valor por defecto (modelo: `MAX_VOTOS_POR_RED_HORA: z.coerce.number().int().positive().default(30)`). Si debe ser **obligatoria en producción**, sigue el patrón de `JWT_SECRET` (usa `esProduccion`). Si necesita transformarse (lista, booleano), mira `CIDR_BLOQUEADOS` o `COOKIE_SECURE` y el objeto `env` del final.
2. `.env.example`: agrega la línea con su comentario con etiqueta. Cópiala a tu `.env`. En Vercel, agrégala en las variables del proyecto.
3. **Usarla:** `import { env } from '../config/env.js'` y `env.MI_VARIABLE`. Si la necesita un servicio, **no importes `env` dentro del servicio**: pásala por constructor desde `contenedor.ts` (patrón de `ConfigVotos`), para que el servicio siga siendo fácil de probar.
4. Si una prueba de integración depende de ella, fíjala en `tests/integracion/preparar.ts` **antes** de los `await import`, porque `env.ts` lee `process.env` al cargarse.
5. Si es de interés general, agrégala a la documentación del `README.md`.

**Verificar:**

```bash
npm run typecheck
npm run dev     # con un valor inválido arranca con "[CONFIGURACION] Variables de entorno no validas" y se detiene
```

---

## 11. Receta: agregar y correr pruebas

Etiqueta: **`[PRUEBAS]`**. Hay dos tipos (cada archivo explica en su encabezado cómo correrlo):

| Tipo | Carpeta | Necesita PostgreSQL | Comando |
| --- | --- | --- | --- |
| Unitarias (lógica pura) | `tests/unit/*.test.ts` | No | `npm run test:unit` |
| Integración (API completa) | `tests/integracion/api.test.ts` | Sí | `npm test` (corre las dos) |

Comandos útiles:

```bash
npm run test:unit
npm test
node --import tsx --test tests/unit/cidr.test.ts                        # un solo archivo unitario
node --import tsx --test --test-concurrency=1 tests/integracion/api.test.ts
node --import tsx --test --test-name-pattern="BLOQUEO OPTIMISTA" tests/integracion/api.test.ts
cd ../frontend && npm test                                              # pruebas del frontend (Vitest)
```

Para que corra la integración:

1. PostgreSQL encendido y la base de pruebas creada: `createdb antifraude_test` (o define `TEST_DATABASE_URL`). `preparar.ts` la **vacía y la migra desde cero** en cada corrida; nunca toca `antifraude`.
2. Si no hay conexión, las pruebas de integración se **omiten** (skip), no fallan: mira el resumen para no confundir "omitido" con "pasó".

Agregar una prueba:

- **Unitaria:** crea o edita un archivo en `tests/unit/` con `describe`/`test` de `node:test` y `assert` de `node:assert/strict`. Importa la función con extensión `.js` (`'../../src/domain/antifraude.js'`).
- **Integración:** agrega un `test(...)` en el `describe` que corresponda de `tests/integracion/api.test.ts`. Usa los helpers `login`, `crearEncuesta`, `pedirToken` y `votar`, y `request(app)` de supertest.
- Los tests de integración comparten la base y los 4 usuarios creados en `before()`; el bloque `[AUDITORIA]` va al final porque verifica la cadena con los registros de todo lo anterior.

---

## 12. Errores comunes y dónde mirar

Todo error llega como `{ error, codigo, correlationId }`. **Copia el `correlationId`** y búscalo en los logs del servidor (JSON, una línea por evento): ahí está el detalle de cualquier `500`.

| Código | HTTP | Qué lo lanza | Causa típica |
| --- | --- | --- | --- |
| `VALIDACION` | 400 | `middlewares/errores.ts` (error de Zod) | El cuerpo no cumple un schema de `schemas/index.ts`; mira `detalles[].campo` |
| `JSON_INVALIDO` | 400 | `middlewares/errores.ts` | El cuerpo no es JSON válido |
| `NO_AUTORIZADO` | 401 | `middlewares/autenticacion.ts`, `services/auth.service.ts` | Sin token, token vencido, sesión cerrada, o clave incorrecta |
| `PROHIBIDO` | 403 | `requierePermiso`; `EncuestasService.obtenerConPermiso`; `VotosService.votar` | El rol no tiene el permiso (`domain/permisos.ts`); o el token de voto es de otra huella |
| `NO_ENCONTRADO` | 404 | `EncuestasService`, `VotosService.encuestaActiva` | La encuesta no existe, está cerrada (en rutas públicas) o no es tuya (se responde 404 a propósito) |
| `RUTA_NO_ENCONTRADA` | 404 | `middlewares/errores.ts` | La URL o el método no existen en `routes/index.ts` |
| `CONFLICTO_VERSION` | 409 | `EncuestasService.cambiarEstado` | Otro admin cambió la encuesta; hay que recargar y reenviar con la `version` nueva |
| `YA_VOTO` | 409 | `VotosService` (`solicitarToken`, y `votar` al capturar `23505`) | Esa huella ya votó (`unique` en la tabla `votos`) |
| `TOKEN_USADO` | 409 | `VotosService.votar` | El token de voto ya se gastó |
| `ENCUESTA_CERRADA` | 409 | `VotosService.votar` (`sumarVotoSiActiva` devolvió `false`) | La encuesta se cerró durante el voto |
| `TOKEN_INVALIDO` | 400 | `VotosService.votar` | El token no existe o es de otra encuesta |
| `TOKEN_VENCIDO` | 410 | `VotosService.votar` | Pasaron más de `TOKEN_VOTO_MINUTOS` |
| `RESPUESTAS_INVALIDAS` | 400 | `VotosService.votar` (`validarRespuestas` en `domain/antifraude.ts`) | Falta una pregunta, hay repetidas o una opción no existe |
| `RED_BLOQUEADA` | 403 | `VotosService.validarRed` | La IP cae en `CIDR_BLOQUEADOS` |
| `RED_NO_PERMITIDA` | 403 | `VotosService.validarRed` | La encuesta tiene `redes_permitidas` y la IP no está en ellas |
| `RIESGO_ALTO` | 403 | `VotosService.solicitarToken` (`evaluarRiesgo`) | Puntaje ≥ `UMBRAL_RIESGO` (bot, sin canvas/WebGL, ráfaga) |
| `LIMITE_PETICIONES` | 429 | `middlewares/limitarPeticiones.ts` | Demasiadas peticiones desde la IP; espera el `Retry-After` |
| `ERROR_INTERNO` | 500 | `middlewares/errores.ts` | Error no controlado; el detalle está solo en el log (busca el `correlationId`) |

Otros problemas frecuentes:

- **No arranca, dice "Variables de entorno no validas":** falta o es inválida una variable; mira el árbol de errores impreso. En producción `JWT_SECRET` y `HASH_SALT` son obligatorios (mínimo 32 y 16 caracteres); en desarrollo tienen valores por defecto. Archivo: `src/config/env.ts`.
- **El login responde bien pero el refresh falla o la sesión se pierde al recargar:** la cookie `rt` es `Secure` y `SameSite=Strict`. Para http local pon `COOKIE_SECURE=false`; `CORS_ORIGIN` debe ser exactamente el origen del front. Archivo: `src/controllers/auth.controller.ts`.
- **Todos los votantes parecen la misma IP (o el CIDR no funciona):** revisa `TRUST_PROXY` (`loopback` en local, `1` en Vercel). Archivo: `src/app.ts` y `src/config/env.ts`.
- **Aviso "ATENCION: ... cambio despues de aplicarse" al migrar:** editaste una migración ya aplicada. Revierte el cambio y crea una migración nueva. Archivo: `src/database/migrar.ts`.
- **`500` con "Falta el middleware cargarEncuestaPropia":** una ruta con `:id` de admin llega al controlador sin `encuestaPropia(...)` en `routes/index.ts`.
- **Las pruebas de integración salen "omitidas":** no hay PostgreSQL o falta la base `antifraude_test` (receta 11).
- **El typecheck falla tras agregar un rol o un permiso:** es esperado, `Record<Rol, ...>` te señala los lugares que faltan (receta 4).
