import { Module } from '@nestjs/common';
import { HttpWebhookTransport, WEBHOOK_TRANSPORT } from '../../common/http/safe-webhook-request.js';
import { JobsGuard, JobTokenVerifier } from '../jobs/job-auth.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { PartnerApiGuard } from './partner-api.guard.js';
import { PartnerReferralsJobService } from './partner-referrals-job.service.js';
import {
  OrgFinancialProductsController,
  PartnerApiController,
  PartnerReferralsJobsController,
  PlatformPartnersController,
  TenantPartnerOffersController,
} from './partners.controllers.js';
import { PartnersService } from './partners.service.js';
import { TenantPartnersService } from './tenant-partners.service.js';

@Module({
  imports: [NotificationsModule, PaymentsModule],
  controllers: [
    PlatformPartnersController,
    OrgFinancialProductsController,
    TenantPartnerOffersController,
    PartnerApiController,
    PartnerReferralsJobsController,
  ],
  providers: [
    PartnersService,
    TenantPartnersService,
    PartnerReferralsJobService,
    PartnerApiGuard,
    JobTokenVerifier,
    JobsGuard,
    { provide: WEBHOOK_TRANSPORT, useClass: HttpWebhookTransport },
  ],
  exports: [PartnersService, PartnerReferralsJobService],
})
export class PartnersModule {}
