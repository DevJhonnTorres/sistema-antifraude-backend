-- =====================================================================
-- [MIGRACIONES] 001 - Esquema inicial del sistema de encuestas anti-fraude
-- Se ejecuta con: npm run migrar  (ver src/database/migrar.ts)
-- Cada migracion corre UNA sola vez y queda registrada en schema_migrations.
-- =====================================================================

-- ---------------------------------------------------------------------
-- [BASE DE DATOS] [ROLES Y PERMISOS] Tabla de administradores
-- rol: superadmin (todo), admin (solo SUS encuestas), auditor (solo lectura)
-- [SEGURIDAD] la clave se guarda como hash bcrypt, nunca en texto plano
-- ---------------------------------------------------------------------
create table administradores (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  nombre text not null check (char_length(nombre) between 1 and 120),
  password_hash text not null,
  rol text not null check (rol in ('superadmin', 'admin', 'auditor')),
  activo boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- [BASE DE DATOS] [TOKEN REFRESCO] Sesiones (refresh tokens rotativos)
-- familia_id: todas las rotaciones de un mismo login. Si alguien reutiliza
-- un token ya rotado, se revoca la familia completa (deteccion de robo).
-- Solo se guarda el hash del token.
-- ---------------------------------------------------------------------
create table sesiones (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references administradores(id) on delete cascade,
  familia_id uuid not null,
  token_hash text not null unique,
  vence_at timestamptz not null,
  revocada_at timestamptz,
  motivo_revocacion text,
  reemplazada_por uuid references sesiones(id) on delete set null,
  ip_hash text,
  created_at timestamptz not null default now()
);
create index sesiones_activas_por_admin on sesiones (admin_id) where revocada_at is null;

-- ---------------------------------------------------------------------
-- [BASE DE DATOS] Encuestas
-- [PROPIEDAD DEL RECURSO] creado_por: el admin duenio de la encuesta
-- [CIDR] redes_permitidas: si tiene valores, solo se vota desde esas redes
-- [BLOQUEO OPTIMISTA] version: sube en cada edicion del admin
-- [TABULACION] total_votos: contador atomico
-- ---------------------------------------------------------------------
create table encuestas (
  id uuid primary key default gen_random_uuid(),
  titulo text not null check (char_length(titulo) between 1 and 200),
  descripcion text not null default '' check (char_length(descripcion) <= 1000),
  activa boolean not null default true,
  creado_por uuid references administradores(id) on delete set null,
  redes_permitidas text[] not null default '{}',
  total_votos integer not null default 0 check (total_votos >= 0),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- [BASE DE DATOS] Preguntas de cada encuesta (opciones = arreglo JSON de textos)
create table preguntas (
  id uuid primary key default gen_random_uuid(),
  encuesta_id uuid not null references encuestas(id) on delete cascade,
  texto text not null check (char_length(texto) between 1 and 300),
  opciones jsonb not null check (jsonb_typeof(opciones) = 'array'),
  orden integer not null default 0,
  unique (encuesta_id, orden)
);

-- ---------------------------------------------------------------------
-- [BASE DE DATOS] [TOKEN DE VOTO] Tokens criptograficos de un solo uso
-- Se emite uno por intento de voto, vence en minutos y queda ligado a la
-- huella del dispositivo. usado_at != null => ya no sirve.
-- ---------------------------------------------------------------------
create table tokens_voto (
  id uuid primary key default gen_random_uuid(),
  encuesta_id uuid not null references encuestas(id) on delete cascade,
  token_hash text not null unique,
  huella_hash text not null,
  ip_hash text not null,
  puntaje_riesgo integer not null default 0,
  vence_at timestamptz not null,
  usado_at timestamptz,
  created_at timestamptz not null default now()
);
create index tokens_voto_vencimiento on tokens_voto (vence_at) where usado_at is null;

-- ---------------------------------------------------------------------
-- [BASE DE DATOS] [ANTI-FRAUDE] Votos
-- unique (encuesta_id, huella_hash): una huella de dispositivo = un voto
-- red_hash: hash del segmento de red (/24 IPv4, /64 IPv6) para detectar rafagas
-- ---------------------------------------------------------------------
create table votos (
  id uuid primary key default gen_random_uuid(),
  encuesta_id uuid not null references encuestas(id) on delete cascade,
  token_id uuid not null unique references tokens_voto(id) on delete cascade,
  huella_hash text not null,
  ip_hash text not null,
  red_hash text not null,
  puntaje_riesgo integer not null default 0,
  created_at timestamptz not null default now(),
  unique (encuesta_id, huella_hash)
);
create index votos_por_red on votos (encuesta_id, red_hash, created_at);

-- [BASE DE DATOS] Respuestas de cada voto (una por pregunta)
create table respuestas (
  id uuid primary key default gen_random_uuid(),
  voto_id uuid not null references votos(id) on delete cascade,
  pregunta_id uuid not null references preguntas(id) on delete cascade,
  opcion text not null,
  unique (voto_id, pregunta_id)
);

-- ---------------------------------------------------------------------
-- [BASE DE DATOS] [TABULACION] Conteo por opcion, actualizado dentro de la
-- misma transaccion SERIALIZABLE del voto (nunca se recalcula a mano).
-- ---------------------------------------------------------------------
create table conteo_opciones (
  pregunta_id uuid not null references preguntas(id) on delete cascade,
  opcion text not null,
  total integer not null default 0 check (total >= 0),
  primary key (pregunta_id, opcion)
);

-- ---------------------------------------------------------------------
-- [BASE DE DATOS] [AUDITORIA] Bitacora encadenada con SHA-256
-- hash = sha256(hash_anterior + datos del registro). Si alguien cambia una
-- fila, la cadena deja de cuadrar (ver GET /api/admin/auditoria/verificar).
-- No tiene llaves foraneas: si se borra una encuesta, el historial queda.
-- ---------------------------------------------------------------------
create table auditoria (
  id bigint generated always as identity primary key,
  created_at timestamptz not null,
  accion text not null,
  entidad text,
  entidad_id text,
  actor text not null,
  actor_id text,
  ip_hash text,
  resultado text not null check (resultado in ('ok', 'rechazado', 'error')),
  detalle jsonb not null default '{}',
  correlation_id text,
  hash_anterior text not null,
  hash text not null unique
);
create index auditoria_por_fecha on auditoria (created_at desc);

-- [AUDITORIA] [SEGURIDAD] La bitacora es de solo insercion: se bloquean UPDATE y DELETE
create function auditoria_inmutable() returns trigger language plpgsql as $$
begin
  raise exception 'La auditoria es inmutable: no se permite %', tg_op;
end;
$$;

create trigger auditoria_sin_cambios
  before update or delete on auditoria
  for each row execute function auditoria_inmutable();
