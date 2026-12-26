import { Controller, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger'
import type { Request } from 'express'
import { adminOperationKey, parseUuid } from '../admin/admin-contract'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { calendarDate } from './availability'
import { integer, invalid, object, queryInt, roomId, roomRead, text } from './room-contract'
import { RoomGuard } from './room-guard'
import { RoomsRepository } from './rooms.repository'
import { ApiAdminRecords, auditFields, bookingFields } from './admin-bookings.openapi'

function filters(req: Request, fields: string[]) {
  roomRead(req, true, true)
  const q = object(req.query, [...fields, 'from', 'to', 'page', 'pageSize'])
  const { from, to } = q
  if (from !== undefined && !calendarDate(from) || to !== undefined && !calendarDate(to) ||
      typeof from === 'string' && typeof to === 'string' && from > to) invalid()
  const page = q.page === undefined ? 1 : queryInt(q.page, Number.MAX_SAFE_INTEGER, 'INVALID_REQUEST')
  const size = q.pageSize === undefined ? 20 : queryInt(q.pageSize, 100, 'INVALID_REQUEST')
  return { q, pagination: [from, to, page, size] }
}

function choice(value: unknown, choices: string[]) {
  if (value === undefined) return
  if (typeof value !== 'string' || !choices.includes(value)) invalid()
  return value
}

@ApiTags('Administration · Bookings and audit')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(RoomGuard)
@Controller('admin')
export class AdminBookingsController {
  constructor(private readonly records: RoomsRepository) {}

  @Get('bookings')
  @ApiAdminRecords('list')
  list(@Req() req: Request) {
    const { q, pagination } = filters(req, Object.keys(bookingFields))
    return this.records.adminRecords(req.roomBookingActor!,
      'SELECT public.admin_booking_list($1,$2,$3,$4,$5,$6,$7,$8) AS data', [
        choice(q.status, bookingFields.status.enum!),
        q.roomId === undefined ? undefined : roomId(q.roomId),
        q.employeeId === undefined ? undefined : parseUuid(q.employeeId),
        ...pagination,
      ])
  }

  @Get('bookings/:bookingId')
  @ApiAdminRecords('detail')
  detail(@Req() req: Request, @Param('bookingId') id: string) {
    roomRead(req, true)
    return this.records.adminRecords(req.roomBookingActor!,
      'SELECT public.admin_booking_detail($1,$2) AS data', [parseUuid(id)])
  }

  @Post('bookings/:bookingId/cancel')
  @HttpCode(200)
  @ApiAdminRecords('cancel')
  cancel(@Req() req: Request, @Param('bookingId') id: string) {
    const key = adminOperationKey(req)
    const body = object(req.body, ['version', 'reason'])
    return this.records.adminCancel(req.roomBookingActor!, key, parseUuid(id),
      integer(body.version, 2147483647), text(body.reason, 5, 200))
  }

  @Get('audit')
  @ApiAdminRecords('audit')
  audit(@Req() req: Request) {
    const { q, pagination } = filters(req, Object.keys(auditFields))
    const action = q.action === undefined ? undefined : text(q.action, 1, 64)
    if (action && !/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(action)) invalid()
    return this.records.adminRecords(req.roomBookingActor!,
      'SELECT public.admin_audit_list($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS data', [
        choice(q.area, auditFields.area.enum!), action,
        q.actorId === undefined ? undefined : parseUuid(q.actorId),
        q.targetId === undefined ? undefined : roomId(q.targetId),
        choice(q.outcome, auditFields.outcome.enum!), ...pagination,
      ])
  }
}
