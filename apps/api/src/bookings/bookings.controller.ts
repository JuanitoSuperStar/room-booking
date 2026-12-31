import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req, Res, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger'
import type { Request, Response } from 'express'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { BookingGuard } from './booking-guard'
import { parseBooking, parseBookingId, parseHistory, parseReschedule, parseSeriesConfirmation, parseSeriesPreview } from './booking'
import { BookingsRepository } from './bookings.repository'
import { bookingError } from './booking-errors'
import { bookingCalendar, seriesCalendar } from './calendar'
import { ApiCalendar, ApiHistory, ApiReschedule, ApiSeriesOperation } from './history-openapi'
import { ApiCancelBooking, ApiCreateBooking, ApiListBookings, ApiSeriesConfirmation, ApiSeriesPreview } from './bookings-openapi'

function operationKey(req: Request) {
  const keys = req.rawHeaders.filter((header, i) => i % 2 === 0 && header.toLowerCase() === 'idempotency-key')
  if (keys.length !== 1) throw bookingError('INVALID_BOOKING')
  return parseBookingId(req.get('Idempotency-Key') ?? '')
}

function includeTitle(req: Request) {
  const keys = Object.keys(req.query)
  if (keys.length && (keys.length !== 1 || req.query.includeTitle !== 'true')) throw bookingError('INVALID_BOOKING')
  return req.query.includeTitle === 'true'
}

function calendarAttachment(res: Response, file: string) {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8')
  res.setHeader('Content-Disposition', 'attachment; filename="room-booking.ics"')
  return file
}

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

  @Get(':bookingId/calendar.ics')
  @ApiCalendar()
  async calendar(@Req() req: Request, @Param('bookingId') id: string, @Res({ passthrough: true }) res: Response) {
    const personal = includeTitle(req)
    const booking = await this.bookings.detail(req.roomBookingActor!, parseBookingId(id))
    return calendarAttachment(res, bookingCalendar(booking, personal))
  }

  @Get(':bookingId')
  @ApiHistory('detail')
  detail(@Req() req: Request, @Param('bookingId') id: string) {
    return this.bookings.detail(req.roomBookingActor!, parseBookingId(id))
  }

  @Put(':bookingId/reschedule')
  @ApiReschedule()
  reschedule(@Req() req: Request, @Param('bookingId') id: string, @Body() body: unknown) {
    const key = operationKey(req)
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

@ApiTags('Bookings')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(BookingGuard)
@Controller('booking-series')
export class BookingSeriesController {
  constructor(private readonly bookings: BookingsRepository) {}

  @Get(':seriesId/calendar.ics')
  @ApiCalendar('series')
  async calendar(@Req() req: Request, @Param('seriesId') id: string, @Res({ passthrough: true }) res: Response) {
    const personal = includeTitle(req)
    const series = await this.bookings.seriesDetail(req.roomBookingActor!, parseBookingId(id))
    return calendarAttachment(res, seriesCalendar(series, personal))
  }

  @Get(':seriesId')
  @ApiSeriesOperation('detail')
  detail(@Req() req: Request, @Param('seriesId') id: string) {
    return this.bookings.seriesDetail(req.roomBookingActor!, parseBookingId(id))
  }

  @Post(':seriesId/cancel-preview')
  @HttpCode(200)
  @ApiSeriesOperation('cancel-preview')
  cancelPreview(@Req() req: Request, @Param('seriesId') id: string, @Body() body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw bookingError('INVALID_BOOKING')
    return this.bookings.cancelPreview(req.roomBookingActor!, parseBookingId(id))
  }

  @Post(':seriesId/cancel')
  @HttpCode(200)
  @ApiSeriesOperation('cancel')
  cancel(@Req() req: Request, @Param('seriesId') id: string, @Body() body: unknown) {
    if (process.env.BOOKING_SERIES_ENABLED !== 'true') throw bookingError('TEMPORARILY_UNAVAILABLE')
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 ||
        !('previewId' in body) || typeof body.previewId !== 'string') throw bookingError('INVALID_BOOKING')
    return this.bookings.cancelSeries(req.roomBookingActor!, operationKey(req), parseBookingId(id), parseBookingId(body.previewId))
  }

  @Post()
  @ApiSeriesConfirmation()
  confirm(@Req() req: Request, @Body() body: unknown) {
    if (process.env.BOOKING_SERIES_ENABLED !== 'true') throw bookingError('TEMPORARILY_UNAVAILABLE')
    return this.bookings.confirm(req.roomBookingActor!, operationKey(req), parseSeriesConfirmation(body))
  }

  @Post('preview')
  @HttpCode(200)
  @ApiSeriesPreview()
  preview(@Req() req: Request, @Body() body: unknown) {
    return this.bookings.preview(req.roomBookingActor!, parseSeriesPreview(body))
  }
}
