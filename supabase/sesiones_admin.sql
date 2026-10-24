-- Sesiones de admin. Se guarda el hash del token, nunca el token.
-- Ejecutar una vez en Supabase > SQL Editor (ya aplicado en el proyecto fmapeszumewnjiradobz).
create table sesiones_admin (
  token_hash text primary key,
  vence_at timestamptz not null
);

alter table sesiones_admin enable row level security;
