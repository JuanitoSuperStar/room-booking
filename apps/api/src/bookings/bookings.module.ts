import { Module, type DynamicModule } from '@nestjs/common'
import { BOOKING_ORIGIN, BookingGuard } from './booking-guard'
import { BookingsController } from './bookings.controller'
import { BookingsRepository } from './bookings.repository'

@Module({})
export class BookingsModule {
  static register(origin: string): DynamicModule {
    return {
      module: BookingsModule,
      controllers: [BookingsController],
      providers: [
        { provide: BOOKING_ORIGIN, useValue: origin },
        BookingGuard,
        BookingsRepository,
      ],
    }
  }
}
