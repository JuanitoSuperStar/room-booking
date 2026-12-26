import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger'
import type { Request } from 'express'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { BookingGuard } from './booking-guard'
import { parseBooking, parseBookingId, parseHistory, parseReschedule } from './booking'
import { BookingsRepository } from './bookings.repository'
import { bookingError } from './booking-errors'
import { ApiHistory, ApiReschedule } from './history-openapi'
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
    return this.bookings.listUpcoming(req.roomBookingActor!)
  }

  @Get('history')
  @ApiHistory('history')
  history(@Req() req: Request) {
    return this.bookings.history(req.roomBookingActor!, parseHistory(req.query))
  }

  @Get('history/rooms')
  @ApiHistory('rooms')
  rooms(@Req() req: Request) {
    return this.bookings.historyRooms(req.roomBookingActor!)
  }

  @Get(':bookingId')
  @ApiHistory('detail')
  detail(@Req() req: Request, @Param('bookingId') id: string) {
    return this.bookings.detail(req.roomBookingActor!, parseBookingId(id))
  }

  @Put(':bookingId/reschedule')
  @ApiReschedule()
  reschedule(@Req() req: Request, @Param('bookingId') id: string, @Body() body: unknown) {
    const keys = req.rawHeaders.filter((header, i) => i % 2 === 0 && header.toLowerCase() === 'idempotency-key')
    if (keys.length !== 1) throw bookingError('INVALID_BOOKING')
    const key = parseBookingId(req.get('Idempotency-Key') ?? '')
    return this.bookings.reschedule(req.roomBookingActor!, key, parseBookingId(id).toLowerCase(), parseReschedule(body))
  }

  @Delete(':bookingId')
  @HttpCode(204)
  @ApiCancelBooking()
  cancel(@Req() req: Request, @Param('bookingId') bookingId: string) {
    return this.bookings.cancel(req.roomBookingActor!, parseBookingId(bookingId))
  }

  @Post()
  @ApiCreateBooking()
  create(@Req() req: Request, @Body() body: unknown) {
    return this.bookings.create(req.roomBookingActor!, parseBooking(body))
  }
}
