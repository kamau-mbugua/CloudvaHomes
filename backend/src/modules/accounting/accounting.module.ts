import { Module } from '@nestjs/common';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { JobsGuard, JobTokenVerifier } from '../jobs/job-auth.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { AccountingController } from './accounting.controller.js';
import { AccountingService } from './accounting.service.js';
import { AccountingSyncJobsController } from './accounting-sync-jobs.controller.js';
import {
  LedgerSyncController,
  QuickBooksConnectController,
  XeroConnectController,
} from './ledger-sync.controller.js';
import { LedgerSyncService } from './ledger-sync.service.js';
import { QuickBooksAdapter } from './quickbooks.adapter.js';
import {
  HttpQuickBooksClient,
  QuickBooksClient,
  SimulatedQuickBooksClient,
} from './quickbooks.client.js';
import { XeroAdapter } from './xero.adapter.js';
import { HttpXeroClient, SimulatedXeroClient, XeroClient } from './xero.client.js';

@Module({
  imports: [NotificationsModule],
  controllers: [
    AccountingController,
    LedgerSyncController,
    QuickBooksConnectController,
    XeroConnectController,
    AccountingSyncJobsController,
  ],
  providers: [
    AccountingService,
    QuickBooksAdapter,
    XeroAdapter,
    LedgerSyncService,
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
    {
      provide: XeroClient,
      inject: [ENV],
      useFactory: (env: Env): XeroClient =>
        env.XERO_MODE === 'live'
          ? new HttpXeroClient(env.XERO_CLIENT_ID, env.XERO_CLIENT_SECRET)
          : new SimulatedXeroClient(),
    },
  ],
  exports: [AccountingService, LedgerSyncService],
})
export class AccountingModule {}
