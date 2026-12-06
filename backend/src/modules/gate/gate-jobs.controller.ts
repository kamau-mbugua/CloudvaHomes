import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { IsISO8601, IsOptional } from 'class-validator';
import { Public } from '../auth/decorators.js';
import { JobsGuard } from '../jobs/job-auth.js';
import { GateLogPurgeService } from './gate-log-purge.service.js';

export class GateLogPurgeJobDto {
  /** Tests only: the moment to purge as of (defaults to now). */
  @IsOptional()
  @IsISO8601()
  now?: string;
}

@ApiExcludeController()
@Public()
@UseGuards(JobsGuard)
@Controller('internal/jobs')
export class GateJobsController {
  constructor(private readonly purgeService: GateLogPurgeService) {}

  /** Daily 01:50 Nairobi: deletes gate records past each organisation's retention window. */
  @Post('gate-log-purge')
  @HttpCode(200)
  async purge(@Body() dto: GateLogPurgeJobDto) {
    return {
      data: await this.purgeService.purgeExpired(dto.now ? new Date(dto.now) : undefined),
    };
  }
}
