import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { Public } from '../auth/decorators.js';
import { JobsGuard } from '../jobs/job-auth.js';
import { QuickBooksSyncService } from './quickbooks-sync.service.js';

/** Scheduled QuickBooks Online sync job. Called every 5 minutes by cron / Cloud Scheduler. */
@ApiExcludeController()
@Public()
@UseGuards(JobsGuard)
@Controller('internal/jobs')
export class AccountingSyncJobsController {
  constructor(private readonly sync: QuickBooksSyncService) {}

  @Post('accounting-sync')
  @HttpCode(200)
  async runDue() {
    return ok(await this.sync.runDue());
  }
}
