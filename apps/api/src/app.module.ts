import { Module, type DynamicModule } from '@nestjs/common'
import { AuthModule } from './auth/auth.module'
import type { AuthConfig } from './auth/auth-config'
import { NotificationsModule } from './notifications/notifications.module'
import { BookingsModule } from './bookings/bookings.module'
import { RoomsModule } from './rooms/rooms.module'
import { HealthController } from './health/health.controller'

@Module({
  controllers: [HealthController],
})
export class AppModule {
  static register(config?: AuthConfig): DynamicModule {
    return { module: AppModule, imports: config ? [AuthModule.register(config), RoomsModule, BookingsModule.register(config.origin), NotificationsModule.register(config.origin)] : [] }
  }
}
