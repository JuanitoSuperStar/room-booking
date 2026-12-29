import { Module, type DynamicModule } from '@nestjs/common'
import { AuthModule } from './auth/auth.module'
import type { AuthConfig } from './auth/auth-config'
import { NotificationsModule } from './notifications/notifications.module'
import { BookingsModule } from './bookings/bookings.module'
import { ReportsModule } from './reports/reports.module'
import { RoomsModule } from './rooms/rooms.module'
import { HealthController } from './health/health.controller'
import { AdminModule } from './admin/admin.module'

@Module({
  controllers: [HealthController],
})
export class AppModule {
  static register(config?: AuthConfig): DynamicModule {
    return { module: AppModule, imports: config ? [AuthModule.register(config), AdminModule, RoomsModule, ReportsModule, BookingsModule.register(config.origin), NotificationsModule.register(config.origin)] : [] }
  }
}
