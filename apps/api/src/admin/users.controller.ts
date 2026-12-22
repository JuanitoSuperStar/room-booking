import { Body, Controller, Get, Param, Patch, Post, Put, Req, Res, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger'
import type { Request, Response } from 'express'
import { AdministratorGuard } from '../auth/admin.controller'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { adminOperationKey, checkAdminRead, directoryActor, parseAdminCommand, parseDirectoryQuery, parseUuid, type CommandAction } from './admin-contract'
import { ApiDirectoryCommand, ApiDirectoryDetail, ApiDirectoryList, ApiDirectoryOperation } from './admin-openapi'
import { UserManagementService } from './user-management.service'
import { AdminError } from './admin-errors'

@ApiTags('Administration')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(AdministratorGuard)
@Controller('admin')
export class UsersController {
  constructor(private readonly users: UserManagementService) {}

  @Get('users')
  @ApiDirectoryList()
  list(@Req() req: Request) {
    checkAdminRead(req, true)
    return this.users.list(directoryActor(req), parseDirectoryQuery(req.query))
  }

  @Get('users/:userId')
  @ApiDirectoryDetail()
  detail(@Req() req: Request, @Param('userId') userId: string) {
    checkAdminRead(req)
    return this.users.detail(directoryActor(req), parseUuid(userId))
  }

  @Get('operations/:operationId')
  @ApiDirectoryOperation()
  operation(@Req() req: Request, @Param('operationId') operationId: string) {
    checkAdminRead(req)
    return this.users.operation(directoryActor(req), parseUuid(operationId))
  }

  private async command(req: Request, res: Response, action: CommandAction, body: unknown, userId?: string) {
    try {
      const result = await this.users.command(directoryActor(req), adminOperationKey(req), parseAdminCommand(action, body, userId))
      res.status(result.status)
      if (result.retryAfter !== undefined) res.setHeader('Retry-After', String(result.retryAfter))
      if (result.location !== undefined) res.setHeader('Location', result.location)
      return result.body
    } catch (error) {
      if (error instanceof AdminError && error.retryAfter !== undefined) res.setHeader('Retry-After', String(error.retryAfter))
      throw error
    }
  }

  @Post('users')
  @ApiDirectoryCommand('create')
  create(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    return this.command(req, res, 'create', body)
  }

  @Patch('users/:userId/profile')
  @ApiDirectoryCommand('profile')
  profile(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown, @Param('userId') userId: string) {
    return this.command(req, res, 'profile', body, userId)
  }

  @Put('users/:userId/status')
  @ApiDirectoryCommand('status')
  status(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown, @Param('userId') userId: string) {
    return this.command(req, res, 'status', body, userId)
  }

  @Put('users/:userId/role')
  @ApiDirectoryCommand('role')
  role(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown, @Param('userId') userId: string) {
    return this.command(req, res, 'role', body, userId)
  }

  @Post('users/:userId/credential-email')
  @ApiDirectoryCommand('credential-email')
  credentialEmail(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown, @Param('userId') userId: string) {
    return this.command(req, res, 'credential-email', body, userId)
  }
}
