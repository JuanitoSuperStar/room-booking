import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger'
import type { Request } from 'express'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { BookingGuard } from './booking-guard'
import { parseBooking } from './booking'
import { BookingsRepository } from './bookings.repository'
import { ApiCreateBooking } from './bookings-openapi'

@ApiTags('Bookings')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(BookingGuard)
@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsRepository) {}

  @Post()
  @ApiCreateBooking()
  create(@Req() req: Request, @Body() body: unknown) {
    return this.bookings.create(req.session.employeeId!, parseBooking(body))
  }
}
