import { Module, type DynamicModule } from '@nestjs/common'
import { NOTIFICATION_ORIGIN, NotificationGuard } from './notification-guard'
import { NotificationsController } from './notifications.controller'
import { NotificationsRepository } from './notifications.repository'

@Module({})
export class NotificationsModule {
  static register(origin: string): DynamicModule {
    return {
      module: NotificationsModule,
      controllers: [NotificationsController],
      providers: [
        { provide: NOTIFICATION_ORIGIN, useValue: origin },
        NotificationGuard,
        NotificationsRepository,
      ],
    }
  }
}
