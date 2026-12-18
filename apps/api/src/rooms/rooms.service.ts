import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { calendarDate, INVALID_DATE, OFFICE_TIME_ZONE, OPENING_HOURS, ROOM_NOT_FOUND, type Availability } from './availability'
import { RoomsRepository } from './rooms.repository'

@Injectable()
export class RoomsService {
  constructor(private readonly rooms: RoomsRepository) {}

  list() {
    return this.rooms.list()
  }

  async availability(roomId: string, date: unknown): Promise<Availability> {
    const day = calendarDate(date)
    if (!day || typeof date !== 'string') throw new BadRequestException(INVALID_DATE)
    if (!await this.rooms.exists(roomId)) throw new NotFoundException(ROOM_NOT_FOUND)

    const closed = day.getUTCDay() === 0 || day.getUTCDay() === 6
    return {
      roomId,
      date,
      timeZone: OFFICE_TIME_ZONE,
      openingHours: closed ? null : OPENING_HOURS,
      slots: closed ? [] : await this.rooms.availability(roomId, date),
    }
  }
}
