import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { Public } from '../auth/decorators.js';
import { JobsGuard } from '../jobs/job-auth.js';
import { LedgerSyncService } from './ledger-sync.service.js';

/** Scheduled accounting sync job (QuickBooks Online & Xero). Called every 5 minutes by cron / Cloud Scheduler. */
@ApiExcludeController()
@Public()
@UseGuards(JobsGuard)
@Controller('internal/jobs')
export class AccountingSyncJobsController {
  constructor(private readonly sync: LedgerSyncService) {}

  @Post('accounting-sync')
  @HttpCode(200)
  async runDue() {
    return ok(await this.sync.runDue());
  }
}
