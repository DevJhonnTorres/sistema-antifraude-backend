# sistema-antifraude-backend

API REST en **Node.js + Express + TypeScript (estricto, sin `any`)** para el proyecto **#18 – Sistema de Encuestas Anti-Fraude con Auditoría**: huella de dispositivo (Canvas, WebGL, red), validación CIDR, tokens criptográficos de un solo uso y tabulación atómica serializable. La consume el frontend [sistema-antifraude-front-](https://github.com/DevJhonnTorres/sistema-antifraude-front-).

> **¿Quieres modificar algo?** Lee la [GUIA-DE-CAMBIOS.md](./GUIA-DE-CAMBIOS.md): explica la arquitectura y trae recetas paso a paso (agregar un campo, un endpoint, un rol, cambiar tiempos de token, reglas anti-fraude, etc.).

## Puesta en marcha

```bash
npm install
cp .env.example .env          # llena DATABASE_URL, JWT_SECRET, HASH_SALT, ADMIN_EMAIL y ADMIN_PASSWORD
createdb antifraude           # o desde DBeaver: crear base "antifraude"
npm run migrar                # aplica migrations/*.sql y crea el superadmin inicial
npm run dev                   # http://localhost:3000/api
```

| Script | Para qué |
| --- | --- |
| `npm run dev` | Servidor con recarga automática (tsx) |
| `npm run build` / `npm start` | Compila a `dist/` y lo ejecuta |
| `npm run typecheck` | Revisión de tipos estricta |
| `npm run migrar` | Migraciones versionadas (idempotente) |
| `npm run crear-admin -- <email> <clave> <superadmin\|admin\|auditor> "<nombre>"` | Crea administradores |
| `npm test` | 59 pruebas: unitarias + integración contra PostgreSQL (base `antifraude_test`) |
| `npm run test:unit` | Solo las unitarias (no necesitan base de datos) |
| `npm run format` | Prettier |

Las pruebas de integración usan una base aparte (`antifraude_test`, o `TEST_DATABASE_URL`), la vacían y la migran desde cero. Si no hay PostgreSQL disponible se omiten.

## Cómo se cumple cada lineamiento

| Lineamiento | Implementación | Dónde |
| --- | --- | --- |
| Doble token | Access JWT de 15 min en el body (el front lo guarda solo en memoria) + Refresh aleatorio en cookie `HttpOnly; SameSite=Strict; Secure; Path=/api/auth` | `services/auth.service.ts`, `controllers/auth.controller.ts` |
| Refresh rotativo | Cada `/auth/refresh` revoca el token usado y entrega uno nuevo. Reusar uno ya rotado revoca toda la familia (detección de robo) | `auth.service.ts → refrescar` |
| Revocación de sesiones concurrentes | Un login nuevo cierra las sesiones anteriores del admin; `/auth/logout-todas` cierra todas; el access token deja de servir al instante porque se valida su sesión | `sesiones.repository.ts`, `middlewares/autenticacion.ts` |
| RBAC/ABAC + propiedad del recurso | Matriz de permisos por rol + middleware que carga la encuesta y verifica que sea del admin (o que su rol vea todas) | `domain/permisos.ts`, `middlewares/autenticacion.ts` |
| Hashing | bcrypt (costo 12) y comparación con hash de relleno para no revelar qué correos existen | `auth.service.ts` |
| Validación, XSS, SQLi | Zod en cada entrada (rechaza `<` y `>`), consultas 100 % parametrizadas, `helmet`, límite de 50 kB por cuerpo | `schemas/index.ts`, `repositories/*` |
| Rate limiting | Por IP y por tipo (login, refresh, votos) con `Retry-After` | `middlewares/limitarPeticiones.ts` |
| Arquitectura limpia | Controladores → Servicios → Repositorios; los servicios dependen de interfaces (`domain/puertos.ts`) y todo se conecta en `contenedor.ts` (inversión de dependencias) | `src/` |
| Migraciones versionadas | `migrations/NNN_*.sql` + tabla `schema_migrations` con checksum; cada migración en su transacción | `database/migrar.ts` |
| Transacciones ACID | Voto en `SERIALIZABLE` con reintento automático ante conflicto (40001) | `config/db.ts`, `services/votos.service.ts` |
| Bloqueo pesimista | `SELECT … FOR UPDATE` del token de voto y de la sesión al refrescar | `tokensVoto.repository.ts`, `sesiones.repository.ts` |
| Bloqueo optimista | Columna `version` en encuestas; abrir/cerrar exige la versión vista → 409 `CONFLICTO_VERSION` | `encuestas.repository.ts → cambiarEstado` |
| Manejo global de excepciones | Un solo manejador: Zod → 400 con detalle, `AppError` → su código, el resto → 500 genérico | `middlewares/errores.ts` |
| Logs estructurados + `x-correlation-id` | JSON por línea con el correlation-id de la petición (se acepta el del cliente o se genera) | `middlewares/correlationId.ts`, `utils/logger.ts` |
| Colas en memoria | Auditoría y limpieza de tokens/sesiones vencidas en una cola con reintentos exponenciales | `utils/cola.ts` |
| **#18 Fingerprinting** | El front calcula SHA-256 de Canvas + WebGL + entorno; el back le suma la red (hash de IP y de segmento /24 o /64). Una huella = un voto por encuesta (`unique`) | `services/votos.service.ts`, front `services/huella.ts` |
| **#18 Validación CIDR** | Algoritmo propio IPv4/IPv6 con BigInt. Por encuesta (`redes_permitidas`) y global (`CIDR_BLOQUEADOS`) | `utils/cidr.ts` |
| **#18 Tokens de un solo uso** | 256 bits aleatorios, guardados como hash, ligados a la huella, vencen en 10 min, se marcan usados dentro de la transacción | `tokensVoto.repository.ts` |
| **#18 Tabulación atómica serializable** | `total_votos` y `conteo_opciones` se suman en la misma transacción `SERIALIZABLE` del voto. Probado con 25 votos simultáneos | `votos.service.ts → votar` |
| **#18 Auditoría** | Bitácora encadenada con SHA-256 (cada registro guarda el hash del anterior), trigger que impide `UPDATE`/`DELETE` y endpoint de verificación | `domain/cadenaAuditoria.ts`, `migrations/001` |
| Puntaje de riesgo | Webdriver, sin canvas/WebGL, user-agent de bot o ráfagas desde la misma red suman puntos; ≥ 60 se rechaza | `domain/antifraude.ts` |

## Endpoints

| Método | Ruta | Quién | Descripción |
| --- | --- | --- | --- |
| GET | `/api/health` | Público | Estado |
| POST | `/api/auth/login` | Público | `{email, password}` → `{accessToken, expiraEn, admin}` + cookie |
| POST | `/api/auth/refresh` | Cookie | Rota el refresh y entrega un access nuevo |
| POST | `/api/auth/logout` | Cookie | Cierra la sesión actual |
| POST | `/api/auth/logout-todas` | Admin | Cierra todas las sesiones del admin |
| GET | `/api/auth/yo` | Admin | Perfil |
| GET | `/api/encuestas` | Público | Encuestas activas |
| GET | `/api/encuestas/:id` | Público | Una encuesta activa |
| POST | `/api/encuestas/:id/token` | Público | Paso 1: `{huella, senales}` → `{token, venceEn}` |
| POST | `/api/encuestas/:id/votar` | Público | Paso 2: `{token, huella, respuestas}` → `{ok, comprobante}` |
| GET | `/api/admin/encuestas` | `encuestas:leer` | Las propias (o todas si el rol lo permite) |
| POST | `/api/admin/encuestas` | `encuestas:crear` | Crea con preguntas y `redes_permitidas` |
| PATCH | `/api/admin/encuestas/:id` | `encuestas:editar` + dueño | `{activa, version}` |
| DELETE | `/api/admin/encuestas/:id` | `encuestas:eliminar` + dueño | Elimina (la auditoría se conserva) |
| GET | `/api/admin/encuestas/:id/resultados` | `resultados:leer` + dueño | Conteo por opción |
| GET | `/api/admin/auditoria` | `auditoria:leer` | Filtros `?accion=&resultado=&limite=` |
| GET | `/api/admin/auditoria/verificar` | `auditoria:verificar` | Recalcula la cadena de hashes |

Toda respuesta de error tiene la forma `{ error, codigo, correlationId }`.

| Rol | Puede |
| --- | --- |
| `superadmin` | Todo, sobre todas las encuestas, y la auditoría |
| `admin` | Crear y gestionar **solo sus** encuestas y ver sus resultados |
| `auditor` | Solo lectura: resultados de todas las encuestas y auditoría |

## Flujo del voto

```mermaid
sequenceDiagram
    participant N as Navegador
    participant API as Backend
    participant DB as PostgreSQL

    N->>N: Huella = SHA-256(Canvas + WebGL + entorno)
    N->>API: POST /encuestas/:id/token {huella, senales}
    API->>API: CIDR (redes permitidas / bloqueadas)
    API->>DB: ¿Esta huella ya votó?
    API->>API: Puntaje de riesgo (bot, ráfaga de red)
    API->>DB: Guarda hash del token (vence en 10 min)
    API-->>N: {token}
    N->>API: POST /encuestas/:id/votar {token, huella, respuestas}
    API->>DB: BEGIN SERIALIZABLE
    API->>DB: SELECT token FOR UPDATE → marcar usado
    API->>DB: total_votos + 1 (solo si sigue activa)
    API->>DB: INSERT voto (unique encuesta+huella) y respuestas
    API->>DB: conteo_opciones + 1
    API->>DB: COMMIT (si hay conflicto, reintenta)
    API-->>N: {ok, comprobante}
    API--)DB: Auditoría encadenada (cola asíncrona)
```

## Estructura

```
├── migrations/            # [MIGRACIONES] SQL versionado
├── src/
│   ├── config/            # env (validado con Zod) y pool/transacciones de PostgreSQL
│   ├── domain/            # tipos, puertos (interfaces), permisos, reglas anti-fraude y cadena de auditoría
│   ├── schemas/           # contratos Zod de entrada
│   ├── repositories/      # SQL (única capa que toca la base)
│   ├── services/          # reglas de negocio
│   ├── controllers/       # HTTP → servicio → respuesta
│   ├── middlewares/       # correlation-id, autenticación/permisos, límite, errores
│   ├── routes/            # mapa de endpoints
│   ├── database/          # migrar.ts y crearAdmin.ts
│   ├── utils/             # CIDR, hash, JWT, cola, logger
│   ├── contenedor.ts      # inyección de dependencias
│   ├── app.ts / server.ts
├── tests/unit/            # algoritmos puros
└── tests/integracion/     # API completa contra PostgreSQL, incluida la concurrencia
```

## Índice de etiquetas (para buscar con Cmd + F)

Todo el código está comentado con etiquetas entre corchetes, **sin tildes**. Busca la etiqueta (por ejemplo `[BASE DE DATOS]`) para encontrar todos los lugares relacionados.

| Etiqueta | Qué encuentras |
| --- | --- |
| `[BASE DE DATOS]` | Tablas, consultas y conexión |
| `[MIGRACIONES]` | Migraciones y superadmin inicial |
| `[TRANSACCION]` | `BEGIN`/`COMMIT` y reintentos |
| `[BLOQUEO PESIMISTA]` / `[BLOQUEO OPTIMISTA]` | `FOR UPDATE`, candados y columna `version` |
| `[AUTENTICACION]` | Login, logout y middleware de sesión |
| `[TOKEN ACCESO]` / `[TOKEN REFRESCO]` | JWT, cookie, rotación y revocación |
| `[ROLES Y PERMISOS]` / `[PROPIEDAD DEL RECURSO]` | RBAC y “la encuesta es tuya” |
| `[VALIDACION]` | Esquemas Zod |
| `[SEGURIDAD]` | Hashes, cabeceras, cookies, XSS |
| `[ANTI-FRAUDE]` / `[HUELLA DIGITAL]` / `[CIDR]` / `[TOKEN DE VOTO]` | Reglas del proyecto #18 |
| `[TABULACION]` | Conteo de votos |
| `[AUDITORIA]` | Bitácora encadenada y verificación |
| `[COLA ASINCRONA]` | Cola en memoria y limpieza |
| `[LOGS]` / `[CORRELATION ID]` / `[ERRORES]` / `[RESILIENCIA]` | Resiliencia y trazabilidad |
| `[LIMITE DE PETICIONES]` | Rate limiting |
| `[RUTAS]` / `[CONTROLADOR]` / `[SERVICIO]` / `[REPOSITORIO]` | Capas de la arquitectura |
| `[CONFIGURACION]` / `[PRUEBAS]` / `[TIPOS]` | Entorno, pruebas y tipos |
| `[SQL]` | Cada consulta SQL explicada en `repositories/*` (tabla, candado, índice) |
| `[NUEVO ENDPOINT]` | Receta para agregar un endpoint (en `routes/index.ts`) |
| `[CAMPO NOMBRE]` | Ejemplo real de un campo agregado a la encuesta (migración `002`, Zod, repositorio, formulario) |
| `[ARQUITECTURA]` | Puertos (interfaces) y composición de dependencias |

## Despliegue (Vercel)

`vercel.json` compila con `npm run build` y sirve `api/index.js` (que usa `dist/`). En Vercel configura las variables de `.env.example` con `NODE_ENV=production`, `COOKIE_SECURE=true` y `TRUST_PROXY=1`, y ejecuta `npm run migrar` contra la base de producción antes del primer uso.

## Limitaciones conocidas

- **Huella de dispositivo:** dos equipos idénticos (mismo modelo, sistema y navegador, por ejemplo una sala de cómputo) pueden producir la misma huella y solo uno podrá votar. Cambiar de navegador cambia la huella. Por eso hay capas adicionales: CIDR, puntaje de riesgo y auditoría.
- **Colas y límite de peticiones en memoria:** en serverless cada instancia tiene los suyos. Con Redis serían globales y persistentes.
