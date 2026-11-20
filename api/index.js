// =====================================================================
// [CONFIGURACION] Punto de entrada para Vercel (funcion serverless)
//
// QUE HACE: reexporta la app de Express ya compilada para que Vercel la
// ejecute como funcion serverless (no hay `app.listen`).
// COMO FUNCIONA:
//   1) `npm run build` (tsc -p tsconfig.build.json) compila src/ a dist/.
//   2) Vercel carga este archivo y usa el export por defecto como manejador HTTP.
//   3) Importa `dist/app.js`, NO `src/`: si no compilas, no existe.
// QUIEN LO USA: Vercel, segun vercel.json (buildCommand `npm run build` y un
//   rewrite que manda TODAS las rutas a /api/index.js).
//   En local y en servidor propio se usa src/server.ts en su lugar.
// SI QUIERES CAMBIAR ALGO:
//   - Para cambiar las variables (DATABASE_URL, JWT_SECRET, COOKIE_SECURE=true,
//     TRUST_PROXY=1...) -> en el panel de Vercel, segun .env.example (no en codigo).
//   - Para que Vercel use otra ruta o carpeta de salida -> vercel.json y
//     `outDir` de tsconfig.build.json; ajusta el `import` de abajo si cambia dist/.
//   - Recuerda ejecutar `npm run migrar` contra la base de produccion antes del primer uso.
// =====================================================================
// [CONFIGURACION] Vercel ejecuta la app de Express como funcion serverless.
// Usa el codigo ya compilado de TypeScript (npm run build => dist/).
export { app as default } from '../dist/app.js';
