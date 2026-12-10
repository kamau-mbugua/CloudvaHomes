import { Module } from '@nestjs/common';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { JobsGuard, JobTokenVerifier } from '../jobs/job-auth.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { AccountingController } from './accounting.controller.js';
import { AccountingService } from './accounting.service.js';
import { AccountingSyncJobsController } from './accounting-sync-jobs.controller.js';
import { QuickBooksSyncController } from './quickbooks-sync.controller.js';
import { QuickBooksSyncService } from './quickbooks-sync.service.js';
import {
  HttpQuickBooksClient,
  QuickBooksClient,
  SimulatedQuickBooksClient,
} from './quickbooks.client.js';

@Module({
  imports: [NotificationsModule],
  controllers: [AccountingController, QuickBooksSyncController, AccountingSyncJobsController],
  providers: [
    AccountingService,
    QuickBooksSyncService,
    JobTokenVerifier,
    JobsGuard,
    {
      provide: QuickBooksClient,
      inject: [ENV],
      useFactory: (env: Env): QuickBooksClient =>
        env.QUICKBOOKS_MODE === 'live'
          ? new HttpQuickBooksClient(
              env.QUICKBOOKS_CLIENT_ID,
              env.QUICKBOOKS_CLIENT_SECRET,
              env.QUICKBOOKS_ENVIRONMENT,
            )
          : new SimulatedQuickBooksClient(),
    },
  ],
  exports: [AccountingService, QuickBooksSyncService],
})
export class AccountingModule {}
