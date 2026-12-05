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
import { ApiBearerAuth, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { Public, RequireOrg, RequirePermission } from '../auth/decorators.js';
import { JobsGuard } from '../jobs/job-auth.js';
import {
  CreatePlannedJobDto,
  ListPlannedJobsQueryDto,
  UpdatePlannedJobDto,
} from './planned-jobs.dto.js';
import { PlannedJobsService } from './planned-jobs.service.js';

@ApiTags('Maintenance')
@ApiBearerAuth()
@RequireOrg()
@Controller('planned-jobs')
export class PlannedJobsController {
  constructor(private readonly planned: PlannedJobsService) {}

  @Get()
  @RequirePermission('maintenance:view')
  list(@Query() q: ListPlannedJobsQueryDto) {
    return this.planned.list(q);
  }

  @Post('run')
  @HttpCode(200)
  @RequirePermission('maintenance:update')
  async run() {
    return ok(await this.planned.run());
  }

  @Get(':id')
  @RequirePermission('maintenance:view')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.planned.get(id));
  }

  @Post()
  @RequirePermission('maintenance:update')
  async create(@Body() dto: CreatePlannedJobDto) {
    return ok(await this.planned.create(dto));
  }

  @Patch(':id')
  @RequirePermission('maintenance:update')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePlannedJobDto) {
    return ok(await this.planned.update(id, dto));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('maintenance:update')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.planned.remove(id);
  }
}

/** Nightly scheduled run across all open organisations. */
@Public()
@UseGuards(JobsGuard)
@Controller('internal/jobs')
export class PlannedJobsInternalController {
  constructor(private readonly planned: PlannedJobsService) {}

  @Post('planned-maintenance')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async runAll() {
    return ok(await this.planned.runAll());
  }
}
