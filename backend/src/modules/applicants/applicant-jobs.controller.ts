import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { IsISO8601, IsOptional } from 'class-validator';
import { Public } from '../auth/decorators.js';
import { JobsGuard } from '../jobs/job-auth.js';
import { ApplicantPurgeService } from './applicant-purge.service.js';

export class ApplicantPurgeJobDto {
  /** Tests only: the moment to purge as of (defaults to now). */
  @IsOptional()
  @IsISO8601()
  now?: string;
}

@ApiExcludeController()
@Public()
@UseGuards(JobsGuard)
@Controller('internal/jobs')
export class ApplicantJobsController {
  constructor(private readonly purgeService: ApplicantPurgeService) {}

  /** Daily 01:40 Nairobi: deletes applicant personal data past the 6-month retention window. */
  @Post('applicant-purge')
  @HttpCode(200)
  async purge(@Body() dto: ApplicantPurgeJobDto) {
    return {
      data: await this.purgeService.purgeExpired(dto.now ? new Date(dto.now) : undefined),
    };
  }
}
