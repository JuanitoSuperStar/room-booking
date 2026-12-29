import { BadRequestException, Controller, Get, Header, Req, StreamableFile, UseGuards } from '@nestjs/common'
import {
  ApiBadRequestResponse, ApiCookieAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation,
  ApiQuery, ApiResponse, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse, type SchemaObject,
} from '@nestjs/swagger'
import type { Request } from 'express'
import { AdministratorGuard } from '../auth/admin.controller'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { calendarDate } from '../rooms/availability'
import { dto } from '../rooms/rooms-openapi'
import { ReportsRepository, type ReportQuery } from './reports.repository'

export function parseReportQuery(url: string): ReportQuery {
  const invalid = () => new BadRequestException('Invalid report dates or room selection.')
  const query = url.slice(url.indexOf('?') + 1)
  try { decodeURIComponent(query) } catch { throw invalid() }
  const params = new URLSearchParams(query)
  for (const key of params.keys()) {
    if (!['from', 'to', 'roomId'].includes(key)) throw invalid()
  }
  const from = params.get('from'), to = params.get('to')
  const start = calendarDate(from), end = calendarDate(to)
  if (!from || !to || !start || !end || params.getAll('from').length !== 1 || params.getAll('to').length !== 1 ||
      end < start || end.getTime() - start.getTime() >= 366 * 86_400_000) throw invalid()
  const rooms = params.getAll('roomId')
  if (rooms.length > 100 || new Set(rooms).size !== rooms.length ||
      rooms.some(id => !/^[a-zA-Z0-9._-]{1,200}$/.test(id) || id === '.' || id === '..')) throw invalid()
  return { from, to, rooms: rooms.length ? rooms : null }
}

const date: SchemaObject = { type: 'string', format: 'date' }
const minutes: SchemaObject = { type: 'number', minimum: 0 }
const epoch: SchemaObject = { type: 'string', pattern: '^-?[0-9]+$' }
const utilization: SchemaObject = { type: 'number', minimum: 0, maximum: 1, nullable: true, description: 'Reserved fraction, unavailable for incomplete coverage or zero openings.' }
const bucket = dto({
  openMinutes: minutes, reservedMinutes: minutes, retainedMinutes: minutes,
  utilization,
  missing: { type: 'array', items: dto({ startEpochMicroseconds: epoch, endEpochMicroseconds: epoch }) },
})
const breakdownBucket = dto({
  openMinutes: minutes, reservedMinutes: minutes, retainedMinutes: minutes, utilization,
  incomplete: { type: 'boolean' },
})
const breakdown = { elapsed: breakdownBucket, future: breakdownBucket, cancellations: { type: 'integer', minimum: 0 } as SchemaObject }
const totals = { elapsed: bucket, future: bucket, cancellations: { type: 'integer', minimum: 0 } as SchemaObject }

@ApiTags('Administration · Reports')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(AdministratorGuard)
@Controller('admin/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsRepository) {}

  @Get('utilization')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read room utilization', description: 'Requires reports:read. Select up to 366 inclusive dates in America/La_Paz. Omit roomId for all rooms.' })
  @ApiQuery({ name: 'from', schema: date })
  @ApiQuery({ name: 'to', schema: date })
  @ApiQuery({ name: 'roomId', required: false, style: 'form', explode: true, schema: {
    type: 'array', maxItems: 100, minItems: 1, uniqueItems: true, items: { type: 'string', maxLength: 200 },
  } })
  @ApiOkResponse({ schema: dto({
    from: date, to: date, observedAt: { type: 'string', format: 'date-time' },
    rooms: { type: 'array', items: dto({ id: { type: 'string' }, name: { type: 'string' }, ...totals }) },
    total: dto(totals),
    scope: { type: 'string', enum: ['all', 'selected'] },
    reportId: { type: 'string', format: 'uuid' }, expiresAt: { type: 'string', format: 'date-time' },
    weekdays: { type: 'array', items: dto({ weekday: { type: 'integer', minimum: 1, maximum: 7 }, ...breakdown }) },
    hours: { type: 'array', items: dto({ hour: { type: 'integer', minimum: 0, maximum: 23 }, ...breakdown }) },
  }) })
  @ApiBadRequestResponse({ description: 'Invalid or oversized report selection.' })
  @ApiUnauthorizedResponse({ description: 'A current verified session is required.' })
  @ApiForbiddenResponse({ description: 'Administrator and reporting access are required.' })
  @ApiServiceUnavailableResponse({ description: 'Identity verification or report capture is unavailable.' })
  utilization(@Req() req: Request) {
    if (Number(req.get('Content-Length') ?? 0) > 0 || req.get('Transfer-Encoding')) throw new BadRequestException()
    return this.reports.utilization(req.roomBookingActor!, parseReportQuery(req.originalUrl))
  }

  @Get('utilization.csv')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Export the displayed room utilization report', description: 'Requires reports:read and the original session. Refresh expired reports.' })
  @ApiQuery({ name: 'reportId', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ content: { 'text/csv': { schema: { type: 'string' } } } })
  @ApiUnauthorizedResponse({ description: 'A current verified session is required.' })
  @ApiForbiddenResponse({ description: 'Administrator and reporting access are required.' })
  @ApiResponse({ status: 410, description: 'The report is unavailable. Refresh before exporting.' })
  @ApiServiceUnavailableResponse({ description: 'Identity verification is unavailable.' })
  async csv(@Req() req: Request) {
    const params = new URLSearchParams(req.originalUrl.split('?').slice(1).join('?'))
    const id = params.size === 1 && !Number(req.get('Content-Length') ?? 0) && !req.get('Transfer-Encoding')
      ? params.get('reportId') : null
    const csv = await this.reports.csv(req.roomBookingActor!, id ?? '')
    return new StreamableFile(Buffer.from(csv), {
      type: 'text/csv; charset=utf-8', disposition: 'attachment; filename="room-utilization.csv"',
    })
  }
}
