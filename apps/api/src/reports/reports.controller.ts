import { BadRequestException, Controller, Get, Header, Req, UseGuards } from '@nestjs/common'
import {
  ApiBadRequestResponse, ApiCookieAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation,
  ApiQuery, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse, type SchemaObject,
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
const bucket = dto({
  openMinutes: minutes, reservedMinutes: minutes, retainedMinutes: minutes,
  utilization: { type: 'number', minimum: 0, maximum: 1, nullable: true, description: 'Reserved fraction, unavailable for incomplete coverage or zero openings.' },
  missing: { type: 'array', items: dto({ startEpochMicroseconds: epoch, endEpochMicroseconds: epoch }) },
})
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
  }) })
  @ApiBadRequestResponse({ description: 'Invalid or oversized report selection.' })
  @ApiUnauthorizedResponse({ description: 'A current verified session is required.' })
  @ApiForbiddenResponse({ description: 'Administrator and reporting access are required.' })
  @ApiServiceUnavailableResponse({ description: 'Identity verification or report capture is unavailable.' })
  utilization(@Req() req: Request) {
    if (Number(req.get('Content-Length') ?? 0) > 0 || req.get('Transfer-Encoding')) throw new BadRequestException()
    return this.reports.utilization(req.roomBookingActor!, parseReportQuery(req.originalUrl))
  }
}
