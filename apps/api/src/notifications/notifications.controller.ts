import { Controller, Get, HttpCode, Param, Patch, Put, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger'
import type { Request } from 'express'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { NotificationGuard } from './notification-guard'
import { notificationError } from './notification-errors'
import { ApiListNotifications, ApiMarkNotification, ApiMarkAllNotifications, ApiPreferences } from './notifications-openapi'
import { parsePreferences } from './preferences'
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
    return this.notifications.list(req.roomBookingActor!)
  }

  @Get('preferences')
  @ApiPreferences(false)
  preferences(@Req() req: Request) {
    return this.notifications.preferences(req.roomBookingActor!)
  }

  @Put('preferences')
  @ApiPreferences(true)
  savePreferences(@Req() req: Request) {
    return this.notifications.preferences(req.roomBookingActor!, parsePreferences(req.body))
  }

  @Patch('read-all')
  @HttpCode(204)
  @ApiMarkAllNotifications()
  markAll(@Req() req: Request) {
    return this.notifications.markAllRead(req.roomBookingActor!)
  }

  @Patch(':notificationId/read')
  @HttpCode(204)
  @ApiMarkNotification()
  markRead(@Req() req: Request, @Param('notificationId') id: string) {
    if (id.length !== 36 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      throw notificationError('INVALID_NOTIFICATION')
    }
    return this.notifications.markRead(req.roomBookingActor!, id)
  }
}
