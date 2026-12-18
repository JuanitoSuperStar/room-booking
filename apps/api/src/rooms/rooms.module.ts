import { Module } from '@nestjs/common'
import { SessionGuard } from '../auth/session.guard'
import { RoomsController } from './rooms.controller'
import { RoomsRepository } from './rooms.repository'
import { RoomsService } from './rooms.service'

@Module({
  controllers: [RoomsController],
  providers: [RoomsRepository, RoomsService, SessionGuard],
})
export class RoomsModule {}
