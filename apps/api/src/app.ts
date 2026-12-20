import 'reflect-metadata'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Express, Request, Response, NextFunction } from 'express'
import { AppModule } from './app.module'
import { AuthStore } from './auth/auth-store'
import type { AuthConfig } from './auth/auth-config'
import { configureOpenApi } from './openapi'

export async function createApp(quiet = false, authConfig?: AuthConfig) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(authConfig), {
    logger: quiet ? false : undefined,
  })
  app.setGlobalPrefix('api')
  if (authConfig) {
    if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY)
    app.use(app.get(AuthStore).middleware())
    // Keep booking parser failures in the same coded error contract as field validation.
    app.useBodyParser('json')
    app.useBodyParser('urlencoded', { extended: true })
    const server: Express = app.getHttpAdapter().getInstance()
    server.use('/api/bookings', (error: unknown, req: Request, _res: Response, next: NextFunction) => {
      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
      if (req.method === 'POST' && req.path === '/' && typeof status === 'number' && status >= 400 && status < 500) {
        req.body = undefined
        next()
      } else {
        next(error)
      }
    })
  }
  configureOpenApi(app)

  const webRoot = resolve(__dirname, '../../web/dist')
  const webIndex = resolve(webRoot, 'index.html')
  if (existsSync(webIndex)) {
    app.useStaticAssets(webRoot)
    const server: Express = app.getHttpAdapter().getInstance()
    server.get(['/dashboard', '/availability'], (_req, res) => res.sendFile(webIndex))
  }

  return app
}
