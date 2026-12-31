import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { Request, Response } from 'express'
import { protectedAccessError } from '../auth/session.guard'
import { SessionAccess } from '../auth/session-access'
import { bookingError } from './booking-errors'

export const BOOKING_ORIGIN = Symbol('BOOKING_ORIGIN')

@Injectable()
export class BookingGuard implements CanActivate {
  constructor(@Inject(BOOKING_ORIGIN) private readonly origin: string, private readonly access: SessionAccess) {}

  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp()
    const req = http.getRequest<Request>()
    http.getResponse<Response>().setHeader('Cache-Control', 'no-store')
    const error = await protectedAccessError(this.access, req, http.getResponse<Response>(), this.origin)
    if (error) throw bookingError(error)
    if (req.method === 'POST' || req.method === 'PUT') {
      if (!req.is('application/json') || req.roomBookingInvalidAdminInput || Object.keys(req.query).length) throw bookingError('INVALID_BOOKING')
    } else if (req.roomBookingInvalidAdminInput ||
        (Object.keys(req.query).length && !(req.method === 'GET' && /^\/api\/(?:bookings\/history|(?:bookings|booking-series)\/[^/]+\/calendar\.ics)\/?$/i.test(req.path))) || Number(req.get('Content-Length') ?? 0) > 0 || req.get('Transfer-Encoding')) {
      throw bookingError('INVALID_BOOKING')
    }
    return true
  }
}
