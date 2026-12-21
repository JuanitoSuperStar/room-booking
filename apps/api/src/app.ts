import 'reflect-metadata'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Express, Request, Response, NextFunction } from 'express'
import { AppModule } from './app.module'
import { AuthStore } from './auth/auth-store'
import type { AuthConfig } from './auth/auth-config'
import { protectedAccessError } from './auth/session.guard'
import { bookingError } from './bookings/booking-errors'
import { notificationError } from './notifications/notification-errors'
import { configureOpenApi } from './openapi'

export async function createApp(quiet = false, authConfig?: AuthConfig) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(authConfig), {
    logger: quiet ? false : undefined,
  })
  app.setGlobalPrefix('api')
  if (authConfig) {
    if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY)
    app.use(app.get(AuthStore).middleware())
    const server: Express = app.getHttpAdapter().getInstance()
    // Express decodes path parameters before Nest guards run.
    server.use('/api/bookings', (req: Request, res: Response, next: NextFunction) => {
      if (req.method === 'DELETE' && /^\/[^/]+\/?$/.test(req.path)) {
        try {
          decodeURIComponent(req.path)
        } catch {
          const error = bookingError(protectedAccessError(req, authConfig.origin) ?? 'INVALID_BOOKING')
          res.setHeader('Cache-Control', 'no-store')
          res.status(error.getStatus()).json(error.getResponse())
          return
        }
      }
      next()
    })
    server.use('/api/notifications', (req: Request, res: Response, next: NextFunction) => {
      if (req.method === 'PATCH' && /^\/[^/]+\/read\/?$/i.test(req.path)) {
        try {
          decodeURIComponent(req.path)
        } catch {
          const error = notificationError(protectedAccessError(req, authConfig.origin) ?? 'INVALID_NOTIFICATION')
          res.setHeader('Cache-Control', 'no-store')
          res.status(error.getStatus()).json(error.getResponse())
          return
        }
      }
      next()
    })
    // Keep body parser failures in the same coded error contract as field validation.
    app.useBodyParser('json')
    app.useBodyParser('urlencoded', { extended: true })
    server.use('/api/bookings', (error: unknown, req: Request, _res: Response, next: NextFunction) => {
      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
      const collection = ['GET', 'HEAD', 'POST'].includes(req.method) && req.path === '/'
      const cancellation = req.method === 'DELETE' && /^\/[^/]+\/?$/.test(req.path)
      if ((collection || cancellation) && typeof status === 'number' && status >= 400 && status < 500) {
        req.body = undefined
        next()
      } else {
        next(error)
      }
    })
    server.use('/api/notifications', (error: unknown, req: Request, _res: Response, next: NextFunction) => {
      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
      const list = ['GET', 'HEAD'].includes(req.method) && req.path === '/'
      const markRead = req.method === 'PATCH' && /^\/(?:read-all|[^/]+\/read)\/?$/i.test(req.path)
      if ((list || markRead) && typeof status === 'number' && status >= 400 && status < 500) {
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
    server.get(['/dashboard', '/availability', '/bookings', '/notifications'], (_req, res) => res.sendFile('index.html', { root: webRoot }))
  }

  return app
}
