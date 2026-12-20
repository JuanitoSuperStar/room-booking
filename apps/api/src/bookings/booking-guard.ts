import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { Request, Response } from 'express'
import { activeSession } from '../auth/session.guard'
import { bookingError } from './booking-errors'

export const BOOKING_ORIGIN = Symbol('BOOKING_ORIGIN')

@Injectable()
export class BookingGuard implements CanActivate {
  constructor(@Inject(BOOKING_ORIGIN) private readonly origin: string) {}

  canActivate(context: ExecutionContext) {
    const http = context.switchToHttp()
    const req = http.getRequest<Request>()
    http.getResponse<Response>().setHeader('Cache-Control', 'no-store')
    if (!activeSession(req)) throw bookingError('AUTHENTICATION_REQUIRED')
    if (req.get('Origin') !== this.origin) throw bookingError('INVALID_ORIGIN')
    if (!req.is('application/json')) throw bookingError('INVALID_BOOKING')
    return true
  }
}
