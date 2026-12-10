import { Module } from '@nestjs/common';
import { HttpWebhookTransport, WEBHOOK_TRANSPORT } from '../../common/http/safe-webhook-request.js';
import { AgencyModule } from '../agency/agency.module.js';
import { JobsGuard, JobTokenVerifier } from '../jobs/job-auth.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { LandlordPartnersService } from './landlord-partners.service.js';
import { PartnerApiGuard } from './partner-api.guard.js';
import { PartnerReferralsJobService } from './partner-referrals-job.service.js';
import {
  LenderPaymentsController,
  OrgFinancialProductsController,
  OwnerPartnerOffersController,
  PartnerApiController,
  PartnerReferralsJobsController,
  PlatformPartnersController,
  TenantPartnerOffersController,
} from './partners.controllers.js';
import { PartnersService } from './partners.service.js';
import { TenantPartnersService } from './tenant-partners.service.js';

@Module({
  imports: [AgencyModule, NotificationsModule, PaymentsModule],
  controllers: [
    PlatformPartnersController,
    OrgFinancialProductsController,
    TenantPartnerOffersController,
    OwnerPartnerOffersController,
    LenderPaymentsController,
    PartnerApiController,
    PartnerReferralsJobsController,
  ],
  providers: [
    PartnersService,
    TenantPartnersService,
    LandlordPartnersService,
    PartnerReferralsJobService,
    PartnerApiGuard,
    JobTokenVerifier,
    JobsGuard,
    { provide: WEBHOOK_TRANSPORT, useClass: HttpWebhookTransport },
  ],
  exports: [PartnersService, PartnerReferralsJobService],
})
export class PartnersModule {}
