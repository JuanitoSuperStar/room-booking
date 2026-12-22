import { Controller, Get, Param, Query, Req, UnauthorizedException, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger'
import type { Request } from 'express'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { AuthStore } from '../auth/auth-store'
import { identityUnavailable, SessionGuard } from '../auth/session.guard'
import { ApiRoomAvailability, ApiRoomsList } from './rooms-openapi'
import { RoomsService } from './rooms.service'

@ApiTags('Rooms')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(SessionGuard)
@Controller('rooms')
export class RoomsController {
  constructor(private readonly rooms: RoomsService, private readonly store: AuthStore) {}

  private async verifyCurrent(req: Request) {
    const current = await this.store.isCurrent(req.roomBookingActor!).catch(() => { throw identityUnavailable() })
    if (!current) throw new UnauthorizedException()
  }

  @Get()
  @ApiRoomsList()
  async list(@Req() req: Request) {
    const result = await this.rooms.list()
    await this.verifyCurrent(req)
    return result
  }

  @Get(':roomId/availability')
  @ApiRoomAvailability()
  async availability(@Req() req: Request, @Param('roomId') roomId: string, @Query('date') date: unknown) {
    const result = await this.rooms.availability(roomId, date)
    await this.verifyCurrent(req)
    return result
  }
}
