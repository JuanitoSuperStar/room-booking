import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { Request, Response } from 'express'
import { activeSession } from '../auth/session.guard'
import { bookingError, type BookingErrorCode } from './booking-errors'

export const BOOKING_ORIGIN = Symbol('BOOKING_ORIGIN')

export function bookingAccessError(req: Request, origin: string): BookingErrorCode | undefined {
  if (!activeSession(req)) return 'AUTHENTICATION_REQUIRED'
  const read = req.method === 'GET' || req.method === 'HEAD'
  if (!read && req.get('Origin') !== origin) return 'INVALID_ORIGIN'
}

@Injectable()
export class BookingGuard implements CanActivate {
  constructor(@Inject(BOOKING_ORIGIN) private readonly origin: string) {}

  canActivate(context: ExecutionContext) {
    const http = context.switchToHttp()
    const req = http.getRequest<Request>()
    http.getResponse<Response>().setHeader('Cache-Control', 'no-store')
    const error = bookingAccessError(req, this.origin)
    if (error) throw bookingError(error)
    if (req.method === 'POST') {
      if (!req.is('application/json')) throw bookingError('INVALID_BOOKING')
    } else if (Object.keys(req.query).length || Number(req.get('Content-Length') ?? 0) > 0 || req.get('Transfer-Encoding')) {
      throw bookingError('INVALID_BOOKING')
    }
    return true
  }
}
