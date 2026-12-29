import { BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException, UnauthorizedException, type OnApplicationShutdown } from '@nestjs/common'
import { Pool } from 'pg'
import { withActorTransaction, type SessionActor } from '../auth/session-state'
import { calculateUtilization } from './utilization'
import { ReportCache, reportCsv } from './report-export'

type ReportInput = {
  capture: Parameters<typeof calculateUtilization>[0]
  metadata: Parameters<typeof calculateUtilization>[1]
}

export type ReportQuery = { from: string; to: string; rooms: string[] | null }

function failure(error: unknown) {
  if (error instanceof Error && 'code' in error && error.code === 'P0001') {
    switch (error.message) {
      case 'AUTHENTICATION_REQUIRED': return new UnauthorizedException()
      case 'ADMIN_REQUIRED': case 'REPORT_REQUIRED': return new ForbiddenException('Reporting access is required.')
      case 'INVALID_REQUEST': return new BadRequestException('Invalid report dates or room selection.')
      case 'REPORT_TOO_LARGE': return new BadRequestException('Select fewer rooms or a shorter period.')
    }
  }
  if (error instanceof UnauthorizedException) return error
  return new ServiceUnavailableException('The report is temporarily unavailable.')
}

export async function captureReport(pool: Pool, actor: SessionActor, query: ReportQuery) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await withActorTransaction(pool, actor, () => new UnauthorizedException(), async client => {
        const { rows } = await client.query<{ input: ReportInput }>(
          'SELECT public.read_room_utilization($1,$2,$3,$4) AS input',
          [actor, query.rooms, query.from, query.to],
        )
        return rows[0].input
      }, true)
    } catch (error) {
      if (attempt === 0 && error instanceof Error && 'code' in error &&
          (error.code === '40001' || error.code === '40P01')) continue
      throw failure(error)
    }
  }
}

@Injectable()
export class ReportsRepository implements OnApplicationShutdown {
  private readonly cache = new ReportCache()
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })

  async utilization(actor: SessionActor, query: ReportQuery) {
    const { capture, metadata } = await captureReport(this.pool, actor, query)
    try {
      const report = calculateUtilization(capture, metadata, query.from, query.to)
      return this.cache.store(actor, { ...report, scope: query.rooms ? 'selected' : 'all' })
    } catch {
      throw new ServiceUnavailableException('The report is temporarily unavailable.')
    }
  }

  async csv(actor: SessionActor, id: string) {
    try {
      await withActorTransaction(this.pool, actor, () => new UnauthorizedException(), async client => {
        const { rows } = await client.query<{ allowed: boolean }>('SELECT public.report_access($1) AS allowed', [actor])
        if (!rows[0].allowed) throw new ForbiddenException('Reporting access is required.')
      }, true)
    } catch (error) {
      if (error instanceof ForbiddenException) throw error
      throw failure(error)
    }
    return reportCsv(this.cache.read(actor, id))
  }

  onApplicationShutdown() {
    return this.pool.end()
  }
}
