import { BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException, UnauthorizedException, type OnApplicationShutdown } from '@nestjs/common'
import { Pool } from 'pg'
import { withActorTransaction, type SessionActor } from '../auth/session-state'
import { calculateUtilization } from './utilization'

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
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })

  async utilization(actor: SessionActor, query: ReportQuery) {
    const { capture, metadata } = await captureReport(this.pool, actor, query)
    try {
      return calculateUtilization(capture, metadata, query.from, query.to)
    } catch {
      throw new ServiceUnavailableException('The report is temporarily unavailable.')
    }
  }

  onApplicationShutdown() {
    return this.pool.end()
  }
}
