import { Injectable } from '@nestjs/common'
import type { SessionActor } from '../auth/session-state'
import { calendarDate } from './availability'
import { RoomsRepository } from './rooms.repository'
import type { RoomFilters, AdminRoomQuery, RoomChange, ImpactChange } from './room-contract'

@Injectable()
export class RoomsService {
  constructor(private readonly rooms: RoomsRepository) {}
  list(actor: SessionActor, filters: RoomFilters) { return this.rooms.list(actor, filters) }
  availability(actor: SessionActor, roomId: string, date: string) {
    const day = calendarDate(date)!
    return this.rooms.availability(actor, roomId, date, day.getUTCDay() === 0 || day.getUTCDay() === 6)
  }
  adminList(actor: SessionActor, query: AdminRoomQuery) { return this.rooms.adminList(actor, query) }
  detail(actor: SessionActor, id: string) { return this.rooms.detail(actor, id) }
  preview(actor: SessionActor, id: string, change: ImpactChange) { return this.rooms.preview(actor, id, change) }
  command(actor: SessionActor, key: string, change: RoomChange) { return this.rooms.command(actor, key, change) }
}
