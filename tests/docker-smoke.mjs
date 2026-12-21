import { verifyWebSurface } from './web-smoke.mjs'

const base = `http://127.0.0.1:${process.env.APP_PORT ?? 3000}`
await verifyWebSurface(base)
console.log('Docker web page, JavaScript asset, workspace routes, health, Swagger UI and OpenAPI passed.')
