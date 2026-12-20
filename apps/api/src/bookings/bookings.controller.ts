import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger'
import type { Request } from 'express'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { BookingGuard } from './booking-guard'
import { parseBooking, parseBookingId } from './booking'
import { BookingsRepository } from './bookings.repository'
import { ApiCancelBooking, ApiCreateBooking, ApiListBookings } from './bookings-openapi'

@ApiTags('Bookings')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(BookingGuard)
@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsRepository) {}

  @Get()
  @ApiListBookings()
  list(@Req() req: Request) {
    return this.bookings.listUpcoming(req.session.employeeId!)
  }

  @Delete(':bookingId')
  @HttpCode(204)
  @ApiCancelBooking()
  cancel(@Req() req: Request, @Param('bookingId') bookingId: string) {
    return this.bookings.cancel(req.session.employeeId!, parseBookingId(bookingId))
  }

  @Post()
  @ApiCreateBooking()
  create(@Req() req: Request, @Body() body: unknown) {
    return this.bookings.create(req.session.employeeId!, parseBooking(body))
  }
}
