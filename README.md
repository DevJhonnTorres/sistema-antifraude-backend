# sistema-antifraude-backend

API REST en Node.js + Express para un sistema de **encuestas anti-fraude con auditoría**. Guarda los datos en PostgreSQL (base administrada de DigitalOcean) y la consume el frontend [sistema-antifraude-front-](https://github.com/DevJhonnTorres/sistema-antifraude-front-).

Hay dos tipos de usuario:

- **Votante:** no tiene cuenta. Ve las encuestas activas y vota una sola vez por encuesta.
- **Admin:** entra con una clave. Crea, abre, cierra y elimina encuestas, ve resultados y la auditoría.

## Uso

```bash
npm install
cp .env.example .env   # y llena DATABASE_URL y ADMIN_PASSWORD
npm run dev            # http://localhost:3000/api
npm test
```

Antes de usarlo, ejecuta `db/schema.sql` en la base (por ejemplo desde el SQL Editor de DBeaver) para crear las tablas.

## Variables de entorno

| Variable | Para qué |
| --- | --- |
| `PORT` | Puerto del servidor (3000 por defecto) |
| `CORS_ORIGIN` | Origen del front permitido (`http://localhost:5173`) |
| `DATABASE_URL` | Cadena de conexión de PostgreSQL. **Solo en el backend**, nunca en el front ni en el repo |
| `DATABASE_CA_CERT` | Opcional: certificado CA de DigitalOcean para verificar el servidor |
| `ADMIN_PASSWORD` | Clave para entrar a la vista de admin |
| `HASH_SALT` | Sal para guardar la IP como hash |
| `SESION_ADMIN_MS` | Duración de la sesión de admin |

## Endpoints

| Método | Ruta | Quién | Descripción |
| --- | --- | --- | --- |
| GET | `/api/health` | Público | Estado del servidor |
| POST | `/api/auth/admin` | Público | Login de admin. Devuelve un `token` |
| GET | `/api/encuestas` | Votante | Encuestas activas con sus preguntas |
| GET | `/api/encuestas/:id` | Votante | Una encuesta activa |
| POST | `/api/encuestas/:id/votar` | Votante | Registra un voto |
| GET | `/api/admin/encuestas` | Admin | Todas las encuestas |
| POST | `/api/admin/encuestas` | Admin | Crea una encuesta con sus preguntas |
| PATCH | `/api/admin/encuestas/:id` | Admin | Abre o cierra (`{ "activa": true/false }`) |
| DELETE | `/api/admin/encuestas/:id` | Admin | Elimina una encuesta |
| GET | `/api/admin/encuestas/:id/resultados` | Admin | Conteo de votos por opción |
| GET | `/api/admin/auditoria` | Admin | Historial. Filtros: `?accion=`, `?resultado=`, `?limite=` |

Las rutas de admin llevan el header `Authorization: Bearer <token>`.

## Estructura

```
├── src/
│   ├── config/        # env.js (variables) y db.js (conexión a PostgreSQL)
│   ├── routes/        # index.js (público) y admin.routes.js (admin)
│   ├── controllers/   # Recibe la petición y responde
│   ├── services/      # Reglas: encuestas, votos, auth y auditoría
│   ├── middlewares/   # auth (token admin), límite de peticiones, 404 y errores
│   ├── utils/         # AppError y hashIp
│   ├── app.js         # Configuración de Express
│   └── server.js      # Arranque del servidor
├── db/
│   └── schema.sql     # Tablas y restricciones
└── tests/             # node:test + supertest
```

## Modelo de datos

```mermaid
erDiagram
    ENCUESTAS ||--o{ PREGUNTAS : tiene
    ENCUESTAS ||--o{ VOTOS : recibe
    VOTOS ||--o{ RESPUESTAS : contiene
    PREGUNTAS ||--o{ RESPUESTAS : se_responde_en

    ENCUESTAS {
        uuid id PK
        text titulo
        text descripcion
        bool activa
        timestamp created_at
    }
    PREGUNTAS {
        uuid id PK
        uuid encuesta_id FK
        text texto
        jsonb opciones
        int orden
    }
    VOTOS {
        uuid id PK
        uuid encuesta_id FK
        uuid votante_id "UNIQUE con encuesta_id"
        text ip_hash
        timestamp created_at
    }
    RESPUESTAS {
        uuid id PK
        uuid voto_id FK
        uuid pregunta_id FK
        text opcion
    }
    AUDITORIA {
        bigint id PK
        timestamp created_at
        text accion
        text entidad
        text entidad_id
        text actor "admin | votante | desconocido"
        text actor_id
        text ip_hash
        text resultado "ok | rechazado"
        jsonb detalle
    }
```

`AUDITORIA` no tiene relación con las demás tablas a propósito: si se borra una encuesta, el historial se conserva.

## Flujo del voto (anti-fraude)

```mermaid
flowchart TD
    A([Votante envía voto]) --> B{Límite de peticiones<br/>20 por minuto por IP}
    B -- Pasa --> C{votante_id es UUID?}
    B -- Excedido --> X1[/429 Demasiadas peticiones/]
    C -- No --> R1[/400 Identificador no válido/]
    C -- Sí --> D{Encuesta existe<br/>y está activa?}
    D -- No --> R2[/404 Encuesta no encontrada/]
    D -- Sí --> E{Cada pregunta respondida<br/>una vez con opción válida?}
    E -- No --> R3[/400 Motivo específico/]
    E -- Sí --> F[Insertar fila en VOTOS]
    F --> G{¿Ya existe voto de<br/>este votante?<br/>unique en la base}
    G -- Sí --> R4[/409 Ya votaste/]
    G -- No --> H[Insertar RESPUESTAS]
    H --> I{¿Se guardaron?}
    I -- No --> J[Borrar el voto<br/>para reintentar] --> X2[/500 Error/]
    I -- Sí --> OK[/201 ok: true/]

    R1 & R2 & R3 & R4 --> LOG1[(AUDITORIA<br/>votar · rechazado · motivo)]
    OK --> LOG2[(AUDITORIA<br/>votar · ok)]
```

Cada intento queda en `AUDITORIA`, aceptado o rechazado, con el motivo.

## Flujo de login de admin

```mermaid
sequenceDiagram
    participant A as Admin (front)
    participant API as Backend
    participant DB as PostgreSQL

    A->>API: POST /api/auth/admin {password}
    API->>API: Límite de peticiones por IP
    alt Clave incorrecta
        API->>DB: AUDITORIA login_admin · rechazado
        API-->>A: 401 Clave incorrecta
    else Clave correcta
        API->>API: Genera token aleatorio (vence en 8 h)
        API->>DB: AUDITORIA login_admin · ok
        API-->>A: 200 {token}
    end

    A->>API: GET /api/admin/... con Authorization: Bearer token
    API->>API: requireAdmin revisa el token
    alt Token válido
        API->>DB: Consulta
        API-->>A: 200 datos
    else Sin token o vencido
        API-->>A: 401 No autorizado
    end
```

## Reglas anti-fraude

| Regla | Dónde se aplica |
| --- | --- |
| Un voto por votante y por encuesta | Restricción `unique (encuesta_id, votante_id)` en la base y revisión en el código (409) |
| Cada pregunta se responde una vez, con una opción válida | `validarRespuestas` en `services/votos.service.js` |
| Solo se vota en encuestas activas | `obtenerEncuesta` con `soloActiva` |
| Límite de intentos por IP | `limitarPeticiones` en `routes/index.js` (login y votos) |
| La IP no se guarda en claro | `hashIp` (SHA-256 con sal) |
| El front no puede leer ni escribir la base directamente | Solo el backend tiene la cadena de conexión (`DATABASE_URL`) |
| Todo intento queda registrado | `registrar` en `services/auditoria.service.js` |

**Limitación conocida:** el identificador del votante vive en el navegador. Si alguien borra el dato o usa otro navegador, puede volver a votar. El hash de IP no basta para bloquearlo, porque varias personas pueden compartir la misma IP (por ejemplo, el wifi de un salón). Por eso la auditoría y el límite de peticiones son las defensas principales.

**Otra limitación:** el límite de peticiones vive en memoria de cada instancia. En Vercel cada instancia lo cuenta por separado, así que es una protección básica, no estricta. Las sesiones de admin sí se guardan en la base (tabla `sesiones_admin`, con el hash del token).

## Auditoría

Se registra cada acción:

| Acción | Actor | Cuándo |
| --- | --- | --- |
| `login_admin` | admin o desconocido | Cada intento de login |
| `crear_encuesta` | admin | Al crear una encuesta |
| `cerrar_encuesta` / `abrir_encuesta` | admin | Al cambiar `activa` |
| `eliminar_encuesta` | admin | Al borrar una encuesta |
| `votar` | votante | Cada voto aceptado (`ok`) o rechazado (`rechazado`, con motivo) |
