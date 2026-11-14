-- =====================================================================
-- [MIGRACIONES] 002: [CAMPO NOMBRE] nombre corto de la encuesta
-- - Entre 3 y 15 caracteres (la misma regla que Zod y el formulario).
-- - Las encuestas que ya existian quedan con '' (por eso el check lo permite).
-- =====================================================================
alter table encuestas
  add column nombre text not null default ''
  check (nombre = '' or char_length(nombre) between 3 and 15);
