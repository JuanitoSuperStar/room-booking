import { Controller, Get, HttpCode, Param, Patch, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger'
import type { Request } from 'express'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { NotificationGuard } from './notification-guard'
import { notificationError } from './notification-errors'
import { ApiListNotifications, ApiMarkNotification, ApiMarkAllNotifications } from './notifications-openapi'
import { NotificationsRepository } from './notifications.repository'

@ApiTags('Notifications')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(NotificationGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsRepository) {}

  @Get()
  @ApiListNotifications()
  list(@Req() req: Request) {
    return this.notifications.list(req.session.employeeId!)
  }

  @Patch('read-all')
  @HttpCode(204)
  @ApiMarkAllNotifications()
  markAll(@Req() req: Request) {
    return this.notifications.markAllRead(req.session.employeeId!)
  }

  @Patch(':notificationId/read')
  @HttpCode(204)
  @ApiMarkNotification()
  markRead(@Req() req: Request, @Param('notificationId') id: string) {
    if (id.length !== 36 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      throw notificationError('INVALID_NOTIFICATION')
    }
    return this.notifications.markRead(req.session.employeeId!, id)
  }
}
