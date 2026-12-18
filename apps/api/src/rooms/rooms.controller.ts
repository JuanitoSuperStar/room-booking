import { Controller, Get, Header, Param, Query, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { SessionGuard } from '../auth/session.guard'
import { ApiRoomAvailability, ApiRoomsList } from './rooms-openapi'
import { RoomsService } from './rooms.service'

@ApiTags('Rooms')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(SessionGuard)
@Controller('rooms')
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiRoomsList()
  list() {
    return this.rooms.list()
  }

  @Get(':roomId/availability')
  @Header('Cache-Control', 'no-store')
  @ApiRoomAvailability()
  availability(@Param('roomId') roomId: string, @Query('date') date: unknown) {
    return this.rooms.availability(roomId, date)
  }
}
