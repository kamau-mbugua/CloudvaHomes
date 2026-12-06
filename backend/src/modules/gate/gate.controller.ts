import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { Public, RequireOrg, RequirePermission } from '../auth/decorators.js';
import {
  CreateStaffRepeatingPassDto,
  GateCheckDto,
  GateEntryDto,
  GateInsideQueryDto,
  ListGateEventsQueryDto,
  ListVisitorPassesQueryDto,
} from './gate.dto.js';
import { GateService } from './gate.service.js';

@ApiTags('Public visitor pass')
@Public()
@Controller('public/visitor-passes')
export class PublicVisitorPassesController {
  constructor(private readonly gate: GateService) {}

  @Get(':token')
  async get(@Param('token') token: string) {
    return ok(await this.gate.getPublicPass(token));
  }
}

@ApiTags('Gate')
@ApiBearerAuth()
@RequireOrg()
@Controller('gate')
export class GateController {
  constructor(private readonly gate: GateService) {}

  @Post('check')
  @HttpCode(200)
  @RequirePermission('gate:record')
  async check(@Body() dto: GateCheckDto) {
    return ok(await this.gate.gateCheck(dto));
  }

  @Post('passes/:id/entry')
  @HttpCode(200)
  @RequirePermission('gate:record')
  async entry(@Param('id', ParseUUIDPipe) id: string, @Body() dto: GateEntryDto) {
    return ok(await this.gate.recordEntry(id, dto));
  }

  @Post('events/:entryId/exit')
  @HttpCode(200)
  @RequirePermission('gate:record')
  async exit(@Param('entryId', ParseUUIDPipe) entryId: string) {
    return ok(await this.gate.recordExit(entryId));
  }

  @Get('inside')
  @RequirePermission('gate:record')
  async inside(@Query() q: GateInsideQueryDto) {
    return ok(await this.gate.inside(q.propertyId));
  }

  @Get('units/:unitId/residents')
  @RequirePermission('gate:manage')
  async unitResidents(@Param('unitId', ParseUUIDPipe) unitId: string) {
    return ok(await this.gate.listUnitResidentsForStaff(unitId));
  }
}

@ApiTags('Gate (staff)')
@ApiBearerAuth()
@RequireOrg()
@Controller()
export class StaffVisitorsController {
  constructor(private readonly gate: GateService) {}

  @Get('visitor-passes')
  @RequirePermission('gate:view')
  listPasses(@Query() q: ListVisitorPassesQueryDto) {
    return this.gate.listPassesForStaff(q);
  }

  @Post('visitor-passes')
  @RequirePermission('gate:manage')
  async createRepeatingPass(@Body() dto: CreateStaffRepeatingPassDto) {
    return ok(await this.gate.createForStaff(dto));
  }

  @Get('gate-events')
  @RequirePermission('gate:view')
  listEvents(@Query() q: ListGateEventsQueryDto) {
    return this.gate.listGateEventsForStaff(q);
  }

  @Post('visitor-passes/:id/cancel')
  @HttpCode(200)
  @RequirePermission('gate:record')
  async cancel(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.gate.cancelForStaff(id));
  }
}
