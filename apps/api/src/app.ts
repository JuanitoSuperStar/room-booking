import 'reflect-metadata'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Express, Request, Response, NextFunction } from 'express'
import { AppModule } from './app.module'
import { SessionAccess } from './auth/session-access'
import { AuthStore } from './auth/auth-store'
import type { AuthConfig } from './auth/auth-config'
import { protectedAccessError } from './auth/session.guard'
import { bookingError } from './bookings/booking-errors'
import { notificationError } from './notifications/notification-errors'
import { configureOpenApi } from './openapi'
import { adminErrorBody, ADMIN_ERRORS, type AdminErrorCode } from './admin/admin-errors'
import { hasRepeatedJsonFields } from './admin/admin-contract'
import { roomAccessError } from './rooms/room-guard'
import { ROOM_ERRORS, roomErrorBody } from './rooms/room-contract'

export async function createApp(quiet = false, authConfig?: AuthConfig) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(authConfig), {
    logger: quiet ? false : undefined,
  })
  app.setGlobalPrefix('api')
  if (authConfig) {
    if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY)
    app.use(app.get(AuthStore).middleware())
    const server: Express = app.getHttpAdapter().getInstance()
    const access = app.get(SessionAccess)
    server.use(['/api/rooms', '/api/admin/rooms', '/api/admin/bookings', '/api/admin/audit'], async (req: Request, res: Response, next: NextFunction) => {
      const admin = /^\/api\/admin\/(?:rooms|bookings|audit)(?:\/|\?|$)/i.test(req.originalUrl)
      try { decodeURIComponent(req.path) } catch {
        res.setHeader('Cache-Control', 'no-store')
        const code = await roomAccessError(access, req, res, authConfig.origin, admin) ??
          (admin ? 'INVALID_REQUEST' : 'INVALID_ROOM_QUERY')
        res.status(ROOM_ERRORS[code][0]).json(roomErrorBody(code))
        return
      }
      try { decodeURIComponent(req.originalUrl.split('?').slice(1).join('?').replace(/\+/g, ' ')) }
      catch { req.roomBookingInvalidAdminInput = true }
      next()
    })
    // Express decodes path parameters before Nest guards run.
    server.use('/api/bookings', async (req: Request, res: Response, next: NextFunction) => {
      if (req.method === 'GET' || req.method === 'HEAD') {
        try { decodeURIComponent(req.originalUrl.split('?').slice(1).join('?')) }
        catch { req.roomBookingInvalidAdminInput = true }
      }
      const move = req.method === 'PUT' && /^\/[^/]+\/reschedule\/?$/i.test(req.path)
      const calendar = (req.method === 'GET' || req.method === 'HEAD') && /^\/[^/]+\/calendar\.ics\/?$/i.test(req.path)
      if (move || calendar || (req.method === 'DELETE' || req.method === 'GET' || req.method === 'HEAD') && /^\/[^/]+\/?$/.test(req.path)) {
        try {
          decodeURIComponent(req.path)
        } catch {
          const error = bookingError(await protectedAccessError(access, req, res, authConfig.origin) ?? 'INVALID_BOOKING')
          res.setHeader('Cache-Control', 'no-store')
          res.status(error.getStatus()).json(error.getResponse())
          return
        }
      }
      next()
    })
    server.use('/api/notifications', async (req: Request, res: Response, next: NextFunction) => {
      if (req.method === 'PATCH' && /^\/[^/]+\/read\/?$/i.test(req.path)) {
        try {
          decodeURIComponent(req.path)
        } catch {
          const error = notificationError(await protectedAccessError(access, req, res, authConfig.origin) ?? 'INVALID_NOTIFICATION')
          res.setHeader('Cache-Control', 'no-store')
          res.status(error.getStatus()).json(error.getResponse())
          return
        }
      }
      next()
    })
    server.use(['/api/admin/users', '/api/admin/operations'], async (req: Request, res: Response, next: NextFunction) => {
      try {
        decodeURIComponent(req.path)
      } catch {
        // A URI decoding error happens before the controller's guard. Keep the
        // same authorization order as the regular administration request.
        res.setHeader('Cache-Control', 'no-store')
        const result = await access.verify(req, res)
        const read = req.method === 'GET' || req.method === 'HEAD'
        const code: AdminErrorCode = result === 'invalid' ? 'AUTHENTICATION_REQUIRED'
          : result === 'unavailable' ? 'IDENTITY_UNAVAILABLE'
            : !req.roomBookingProfile?.permissions.includes(read ? 'users:read' : 'users:manage') ? 'ADMIN_REQUIRED'
              : !read && req.get('Origin') !== authConfig.origin ? 'INVALID_ORIGIN' : 'INVALID_REQUEST'
        res.status(ADMIN_ERRORS[code][0]).json(adminErrorBody(code))
        return
      }
      const query = req.originalUrl.split('?').slice(1).join('?')
      try {
        decodeURIComponent(query.replace(/\+/g, ' '))
      } catch {
        req.roomBookingInvalidAdminInput = true
      }
      next()
    })
    // Keep body parser failures in the same coded error contract as field validation.
    const jsonOptions = {
      limit: '100kb',
      verify(req: Request, _res: Response, buffer: Buffer, encoding: string) {
        if (!/^\/api\/(?:admin\/(?:users|operations|rooms|bookings|audit)|bookings|booking-series\/preview|notifications\/preferences)(?:\/|\?|$)/i.test(req.originalUrl)) return
        try {
          if (hasRepeatedJsonFields(new TextDecoder(encoding, { fatal: true }).decode(buffer))) {
            req.roomBookingInvalidAdminInput = true
          }
        } catch {
          req.roomBookingInvalidAdminInput = true
        }
      },
    }
    app.useBodyParser('json', jsonOptions)
    app.useBodyParser('urlencoded', { extended: true })
    server.use('/api/booking-series/preview', (error: unknown, req: Request, _res: Response, next: NextFunction) => {
      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
      if (req.method === 'POST' && typeof status === 'number' && status >= 400 && status < 500) {
        req.roomBookingInvalidAdminInput = true
        req.body = undefined
        next()
      } else next(error)
    })
    server.use('/api/bookings', (error: unknown, req: Request, _res: Response, next: NextFunction) => {
      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
      const read = ['GET', 'HEAD'].includes(req.method) && /^\/(?:history\/rooms|[^/]+)?\/?$/i.test(req.path)
      const collection = req.method === 'POST' && req.path === '/'
      const cancellation = req.method === 'DELETE' && /^\/[^/]+\/?$/.test(req.path)
      const move = req.method === 'PUT' && /^\/[^/]+\/reschedule\/?$/i.test(req.path)
      if ((read || collection || cancellation || move) && typeof status === 'number' && status >= 400 && status < 500) {
        req.roomBookingInvalidAdminInput = true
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
      const preferences = req.method === 'PUT' && /^\/preferences\/?$/i.test(req.path)
      if ((list || markRead || preferences) && typeof status === 'number' && status >= 400 && status < 500) {
        req.body = undefined
        next()
      } else {
        next(error)
      }
    })
    server.use('/api/admin/access', (error: unknown, req: Request, _res: Response, next: NextFunction) => {
      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
      if (['GET', 'HEAD'].includes(req.method) && req.path === '/' && typeof status === 'number' && status >= 400 && status < 500) {
        req.body = undefined
        next()
      } else {
        next(error)
      }
    })
    server.use(['/api/admin/users', '/api/admin/operations', '/api/admin/rooms', '/api/admin/bookings', '/api/admin/audit', '/api/rooms'], (error: unknown, req: Request, _res: Response, next: NextFunction) => {
      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
      if (typeof status === 'number' && status >= 400 && status < 500) {
        req.body = undefined
        req.roomBookingInvalidAdminInput = true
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
    server.get(['/dashboard', '/availability', '/bookings', '/notifications', '/admin/users', '/admin/rooms', '/admin/rooms/:roomId/schedule', '/admin/bookings', '/admin/reports', '/admin/audit'], (_req, res) => res.sendFile('index.html', { root: webRoot }))
  }

  return app
}
