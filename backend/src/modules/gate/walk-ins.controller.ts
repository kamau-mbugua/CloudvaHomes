import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ok } from '../../common/http/response.js';
import { Public, RequireOrg, RequirePermission } from '../auth/decorators.js';
import { sendFile } from '../files/uploads.controller.js';
import {
  CreateWalkInDto,
  DecideWalkInDto,
  GateEntryDto,
  GatePropertyQueryDto,
  ListWalkInsQueryDto,
} from './gate.dto.js';
import { WalkInsService } from './walk-ins.service.js';

@ApiTags('Public walk-in answer')
@Public()
@Controller('public/walk-ins')
export class PublicWalkInsController {
  constructor(private readonly walkIns: WalkInsService) {}

  @Get(':token')
  async get(@Param('token') token: string) {
    return ok(await this.walkIns.getPublicWalkIn(token));
  }

  @Get(':token/photo')
  async photo(@Param('token') token: string, @Res({ passthrough: true }) res: Response) {
    const { upload, data } = await this.walkIns.getPublicWalkInPhoto(token);
    return sendFile(res, upload, data);
  }

  @Post(':token/approve')
  @HttpCode(200)
  async approve(@Param('token') token: string) {
    return ok(await this.walkIns.answerPublicWalkIn(token, true));
  }

  @Post(':token/reject')
  @HttpCode(200)
  async reject(@Param('token') token: string) {
    return ok(await this.walkIns.answerPublicWalkIn(token, false));
  }
}

@ApiTags('Gate')
@ApiBearerAuth()
@RequireOrg()
@Controller('gate')
export class GateWalkInsController {
  constructor(private readonly walkIns: WalkInsService) {}

  @Get('units')
  @RequirePermission('gate:record')
  async units(@Query() q: GatePropertyQueryDto) {
    return ok(await this.walkIns.listGateUnits(q.propertyId));
  }

  @Get('walk-ins')
  @RequirePermission('gate:record')
  list(@Query() q: GatePropertyQueryDto) {
    return this.walkIns.listForGate(q.propertyId);
  }

  @Post('walk-ins')
  @RequirePermission('gate:record')
  async create(@Body() dto: CreateWalkInDto) {
    return ok(await this.walkIns.create(dto));
  }

  @Post('walk-ins/:id/decide')
  @HttpCode(200)
  @RequirePermission('gate:record')
  async decide(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideWalkInDto) {
    return ok(await this.walkIns.guardDecide(id, dto));
  }

  @Post('walk-ins/:id/entry')
  @HttpCode(200)
  @RequirePermission('gate:record')
  async entry(@Param('id', ParseUUIDPipe) id: string, @Body() dto: GateEntryDto) {
    return ok(await this.walkIns.recordEntry(id, dto));
  }
}

@ApiTags('Gate (staff)')
@ApiBearerAuth()
@RequireOrg()
@Controller('walk-ins')
export class StaffWalkInsController {
  constructor(private readonly walkIns: WalkInsService) {}

  @Get()
  @RequirePermission('gate:view')
  list(@Query() q: ListWalkInsQueryDto) {
    return this.walkIns.listForStaff(q);
  }
}
