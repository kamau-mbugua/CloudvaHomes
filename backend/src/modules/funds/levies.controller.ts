import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { Public, RequirePermission } from '../auth/decorators.js';
import { RunQueryDto } from '../billing/invoices/invoices.dto.js';
import { JobsGuard } from '../jobs/job-auth.js';
import {
  CancelLevyDto,
  CreateLevyDto,
  ListLeviesQueryDto,
  PreviewLevyDto,
  UpdateLevyDto,
} from './levies.dto.js';
import { LeviesService } from './levies.service.js';

@ApiTags('Estate Special Levies')
@ApiBearerAuth()
@Controller('levies')
export class LeviesController {
  constructor(private readonly levies: LeviesService) {}

  @Get()
  @RequirePermission('charges:view')
  async list(@Query() q: ListLeviesQueryDto) {
    return ok(await this.levies.list(q));
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermission('charges:view')
  async preview(@Body() dto: PreviewLevyDto) {
    return ok(await this.levies.preview(dto));
  }

  @Get(':id')
  @RequirePermission('charges:view')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.levies.get(id));
  }

  @Post()
  @RequirePermission('charges:update')
  async create(@Body() dto: CreateLevyDto) {
    return ok(await this.levies.create(dto));
  }

  @Patch(':id')
  @RequirePermission('charges:update')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLevyDto) {
    return ok(await this.levies.update(id, dto));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('charges:update')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.levies.remove(id);
  }

  @Post(':id/issue')
  @HttpCode(200)
  @RequirePermission('charges:update', 'invoices:create')
  async issue(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.levies.issue(id));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('charges:update')
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelLevyDto) {
    return ok(await this.levies.cancel(id, dto));
  }
}

/** Scheduled daily 00:40 Nairobi: bills due levy instalments across open organisations. */
@ApiExcludeController()
@Public()
@UseGuards(JobsGuard)
@Controller('internal/jobs')
export class LevyJobsController {
  constructor(private readonly levies: LeviesService) {}

  @Post('levy-instalments')
  @HttpCode(200)
  async levyInstalments(@Body() dto: RunQueryDto) {
    return ok(await this.levies.billDueAll(dto.date));
  }
}
