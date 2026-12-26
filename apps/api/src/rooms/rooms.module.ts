import { AdminBookingsController } from './admin-bookings.controller'
import { Module } from '@nestjs/common'
import { AdminRoomsController, RoomsController } from './rooms.controller'
import { RoomsRepository } from './rooms.repository'
import { RoomsService } from './rooms.service'
import { RoomGuard } from './room-guard'

@Module({ controllers: [AdminBookingsController, RoomsController, AdminRoomsController], providers: [RoomsRepository, RoomsService, RoomGuard] })
export class RoomsModule {}
