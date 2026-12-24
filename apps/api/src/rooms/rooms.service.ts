import { Injectable } from '@nestjs/common'
import type { SessionActor } from '../auth/session-state'
import type { ScheduleChange } from './schedule-contract'
import { RoomsRepository } from './rooms.repository'
import type { RoomFilters, AdminRoomQuery, RoomChange, ImpactChange } from './room-contract'

@Injectable()
export class RoomsService {
  constructor(private readonly rooms: RoomsRepository) {}
  list(actor: SessionActor, filters: RoomFilters) { return this.rooms.list(actor, filters) }
  availability(actor: SessionActor, roomId: string, date: string) {
    return this.rooms.availability(actor, roomId, date)
  }
  adminList(actor: SessionActor, query: AdminRoomQuery) { return this.rooms.adminList(actor, query) }
  detail(actor: SessionActor, id: string) { return this.rooms.detail(actor, id) }
  schedule(actor: SessionActor, id: string, range?: { from: string; to: string }, closureId?: string) {
    return this.rooms.schedule(actor, id, range, closureId)
  }
  scheduleCommand(actor: SessionActor, key: string, id: string, change: ScheduleChange, token: string) {
    return this.rooms.scheduleCommand(actor, key, id, change, token)
  }
  preview(actor: SessionActor, id: string, change: ImpactChange | ScheduleChange) { return this.rooms.preview(actor, id, change) }
  command(actor: SessionActor, key: string, change: RoomChange) { return this.rooms.command(actor, key, change) }
}
