import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Req, Res, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger'
import type { Request, Response } from 'express'
import { SESSION_SECURITY_SCHEME } from '../auth/auth-openapi'
import { adminOperationKey } from '../admin/admin-contract'
import { RoomGuard } from './room-guard'
import { parseAdminRoomQuery, parseAvailabilityDate, parseImpact, parseRoomChange, parseRoomFilters, roomId, roomRead, roomWrite, type RoomChange } from './room-contract'
import { closureId, scheduleRange, schedulePreview, scheduleCommand, type ScheduleAction } from './schedule-contract'
import { ApiSchedule, ApiClosureDetail, ApiScheduleCommand, ApiRoomAvailability, ApiRoomsList, ApiAdminRoomList, ApiAdminRoomDetail, ApiRoomCommand, ApiRoomImpact } from './rooms-openapi'
import { RoomsService } from './rooms.service'

@ApiTags('Rooms')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(RoomGuard)
@Controller('rooms')
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Get()
  @ApiRoomsList()
  list(@Req() req: Request) {
    roomRead(req, false, true)
    return this.rooms.list(req.roomBookingActor!, parseRoomFilters(req.query))
  }

  @Get(':roomId/availability')
  @ApiRoomAvailability()
  availability(@Req() req: Request, @Param('roomId') id: string) {
    roomRead(req, false, true)
    return this.rooms.availability(req.roomBookingActor!, roomId(id, 'INVALID_ROOM_QUERY'), parseAvailabilityDate(req.query))
  }
}

@ApiTags('Administration · Rooms')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(RoomGuard)
@Controller('admin/rooms')
export class AdminRoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Get()
  @ApiAdminRoomList()
  list(@Req() req: Request) {
    roomRead(req, true, true)
    return this.rooms.adminList(req.roomBookingActor!, parseAdminRoomQuery(req.query))
  }

  @Get(':roomId')
  @ApiAdminRoomDetail()
  detail(@Req() req: Request, @Param('roomId') id: string) {
    roomRead(req, true)
    return this.rooms.detail(req.roomBookingActor!, roomId(id))
  }

  @Post(':roomId/impact')
  @ApiRoomImpact()
  async impact(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('roomId') id: string, @Body() body: unknown) {
    roomWrite(req)
    const result = await this.rooms.preview(req.roomBookingActor!, roomId(id), req.body?.command === 'status' ? parseImpact(body) : schedulePreview(body))
    res.status(200)
    return result
  }

  private async command(req: Request, res: Response, action: RoomChange['action'], body: unknown, id?: string) {
    const key = adminOperationKey(req)
    const receipt = await this.rooms.command(req.roomBookingActor!, key, parseRoomChange(action, body, id))
    res.status(receipt.status)
    if (receipt.status === 201) res.setHeader('Location', '/api/admin/rooms/' + encodeURIComponent(receipt.body.id))
    return receipt.body
  }

  @Post()
  @ApiRoomCommand('create')
  create(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    return this.command(req, res, 'create', body)
  }

  @Patch(':roomId')
  @ApiRoomCommand('edit')
  edit(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('roomId') id: string, @Body() body: unknown) {
    return this.command(req, res, 'edit', body, id)
  }

  @Put(':roomId/status')
  @ApiRoomCommand('status')
  status(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('roomId') id: string, @Body() body: unknown) {
    return this.command(req, res, 'status', body, id)
  }

  @Get(':roomId/schedule')
  @ApiSchedule()
  schedule(@Req() req: Request, @Param('roomId') id: string) {
    roomRead(req, true, true)
    return this.rooms.schedule(req.roomBookingActor!, roomId(id), scheduleRange(req.query))
  }

  @Get(':roomId/closures/:closureId')
  @ApiClosureDetail()
  closure(@Req() req: Request, @Param('roomId') id: string, @Param('closureId') target: string) {
    roomRead(req, true)
    return this.rooms.schedule(req.roomBookingActor!, roomId(id), undefined, closureId(target))
  }

  private async saveSchedule(req: Request, res: Response, action: ScheduleAction) {
    const key = adminOperationKey(req)
    const id = roomId(req.params.roomId)
    const { change, impactToken } = scheduleCommand(action, req.body, req.params.closureId === undefined ? undefined : closureId(req.params.closureId))
    const receipt = await this.rooms.scheduleCommand(req.roomBookingActor!, key, id, change, impactToken)
    res.status(receipt.status)
    if (receipt.status === 201) res.setHeader('Location', `/api/admin/rooms/${id}/closures/${receipt.body.closure!.id}`)
    return receipt.body
  }

  @Put(':roomId/weekly')
  @ApiScheduleCommand('weekly')
  weekly(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.saveSchedule(req, res, 'weekly')
  }

  @Post(':roomId/closures')
  @ApiScheduleCommand('closure_create')
  createClosure(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.saveSchedule(req, res, 'closure_create')
  }

  @Put(':roomId/closures/:closureId')
  @ApiScheduleCommand('closure_update')
  updateClosure(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.saveSchedule(req, res, 'closure_update')
  }

  @Delete(':roomId/closures/:closureId')
  @ApiScheduleCommand('closure_delete')
  deleteClosure(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.saveSchedule(req, res, 'closure_delete')
  }
}
