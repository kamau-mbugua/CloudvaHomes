import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { FilesModule } from '../files/files.module.js';
import { FundsModule } from '../funds/funds.module.js';
import { GateModule } from '../gate/gate.module.js';
import { JobsGuard, JobTokenVerifier } from '../jobs/job-auth.js';
import { MaintenanceModule } from '../maintenance/maintenance.module.js';
import { MpesaModule } from '../mpesa/mpesa.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { PortfolioModule } from '../portfolio/portfolio.module.js';
import { BroadcastsController } from './broadcasts.controller.js';
import { BroadcastsService } from './broadcasts.service.js';
import { MessagesService } from './messages.service.js';
import { TenantAccountsService } from './tenant-accounts.service.js';
import {
  PublicCertificatesController,
  ReminderJobsController,
  TenantAccessController,
  TenantPortalController,
} from './tenant-portal.controller.js';
import { TenantPortalService } from './tenant-portal.service.js';
import { PaymentCertificatesService } from './payment-certificates.service.js';
import { TenantNoticesController } from './tenant-notices.controller.js';

/** Tenant portal & reminders (phase 7). */
@Module({
  imports: [
    PortfolioModule,
    BillingModule,
    PaymentsModule,
    FundsModule,
    GateModule,
    MpesaModule,
    FilesModule,
    MaintenanceModule,
  ],
  controllers: [
    TenantAccessController,
    TenantPortalController,
    TenantNoticesController,
    ReminderJobsController,
    BroadcastsController,
    PublicCertificatesController,
  ],
  providers: [
    MessagesService,
    BroadcastsService,
    TenantAccountsService,
    TenantPortalService,
    PaymentCertificatesService,
    JobTokenVerifier,
    JobsGuard,
  ],
})
export class TenantPortalModule {}
