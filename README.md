# sistema-antifraude-backend

API REST en Node.js + Express que alimenta al frontend [sistema-antifraude-front-](https://github.com/DevJhonnTorres/sistema-antifraude-front-).

## Uso

```bash
npm install
cp .env.example .env   # opcional, hay valores por defecto
npm run dev            # http://localhost:3000/api
npm test
```

## Endpoints

| Método | Ruta                  | Descripción                                                       |
| ------ | --------------------- | ----------------------------------------------------------------- |
| GET    | `/api/health`         | Estado del servidor                                               |
| GET    | `/api/cartas`         | Cartas de Clash Royale. Filtros opcionales: `?rareza=` y `?tipo=` |
| GET    | `/api/cartas/:id`     | Una carta por id (404 si no existe)                               |
| GET    | `/api/personajes`     | Personajes de Harry Potter (proxy a hp-api con cache en memoria). `?conImagen=true` filtra los que tienen foto |
| GET    | `/api/perfil`         | Datos del perfil                                                  |

## Estructura

```
├── src/
│   ├── config/        # Variables de entorno
│   ├── routes/        # Definición de endpoints
│   ├── controllers/   # Manejo de request/response
│   ├── services/      # Lógica: lectura de datos, consumo de hp-api y cache
│   ├── data/          # cartas.json y perfil.json
│   ├── middlewares/   # 404 y manejo de errores
│   ├── utils/         # AppError
│   ├── app.js         # Configuración de Express
│   └── server.js      # Arranque del servidor
└── tests/             # Pruebas (node:test + supertest)
```
