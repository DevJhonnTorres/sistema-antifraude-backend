-- Esquema del sistema de encuestas anti-fraude con auditoria.
-- Pegarlo en Supabase > SQL Editor y ejecutarlo una vez.

create table encuestas (
  id uuid primary key default gen_random_uuid(),
  titulo text not null check (char_length(titulo) between 1 and 200),
  descripcion text not null default '',
  activa boolean not null default true,
  created_at timestamptz not null default now()
);

create table preguntas (
  id uuid primary key default gen_random_uuid(),
  encuesta_id uuid not null references encuestas(id) on delete cascade,
  texto text not null,
  opciones jsonb not null,
  orden int not null default 0
);

-- un voto por votante y por encuesta: la restriccion unique es la regla anti-fraude en la base
create table votos (
  id uuid primary key default gen_random_uuid(),
  encuesta_id uuid not null references encuestas(id) on delete cascade,
  votante_id uuid not null,
  ip_hash text not null,
  created_at timestamptz not null default now(),
  unique (encuesta_id, votante_id)
);

create table respuestas (
  id uuid primary key default gen_random_uuid(),
  voto_id uuid not null references votos(id) on delete cascade,
  pregunta_id uuid not null references preguntas(id) on delete cascade,
  opcion text not null,
  unique (voto_id, pregunta_id)
);

create table auditoria (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  accion text not null,
  entidad text,
  entidad_id text,
  actor text not null,
  actor_id text,
  ip_hash text,
  resultado text not null default 'ok',
  detalle jsonb not null default '{}'
);

-- sin politicas: el cliente anonimo no puede leer ni escribir; solo el backend (service key) entra
alter table encuestas enable row level security;
alter table preguntas enable row level security;
alter table votos enable row level security;
alter table respuestas enable row level security;
alter table auditoria enable row level security;
