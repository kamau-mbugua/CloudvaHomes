import { forwardRef, Module } from '@nestjs/common';
import {
  CALENDAR_FETCH_TRANSPORT,
  DefaultCalendarFetchTransport,
} from '../../common/http/safe-fetch.js';
import { ApplicantsModule } from '../applicants/applicants.module.js';
import { FilesModule } from '../files/files.module.js';
import { JobsGuard, JobTokenVerifier } from '../jobs/job-auth.js';
import { MpesaModule } from '../mpesa/mpesa.module.js';
import { IdNumbers } from '../portfolio/id-numbers.js';
import { BookingsController } from './bookings/bookings.controller.js';
import { BookingsService } from './bookings/bookings.service.js';
import { GuestRegistrationService } from './bookings/guest-registration.service.js';
import { CleaningController } from './cleaning/cleaning.controller.js';
import { CleaningService } from './cleaning/cleaning.service.js';
import { HostDashboardController } from './dashboard/host-dashboard.controller.js';
import { HostDashboardService } from './dashboard/host-dashboard.service.js';
import { GuestsController } from './guests/guests.controller.js';
import { GuestsService } from './guests/guests.service.js';
import {
  CalendarConflictsController,
  CalendarFeedsController,
} from './ical/calendar-feeds.controller.js';
import { CalendarFeedsService } from './ical/calendar-feeds.service.js';
import { StaysJobsController } from './jobs/stays-jobs.controller.js';
import { ListingsController } from './listings/listings.controller.js';
import { ListingsService } from './listings/listings.service.js';
import { GuestNoticesService } from './notices/guest-notices.service.js';
import {
  StayPaymentsController,
  StayReceiptsController,
} from './payments/stay-payments.controller.js';
import { StayPaymentsService } from './payments/stay-payments.service.js';
import { PromoCodesController } from './promo-codes/promo-codes.controller.js';
import { PromoCodesService } from './promo-codes/promo-codes.service.js';
import { PublicSiteController } from './public/public-site.controller.js';
import { PublicSiteService } from './public/public-site.service.js';
import { HostReportsController } from './reports/host-reports.controller.js';
import { HostReportsService } from './reports/host-reports.service.js';
import { GuestRatingsService } from './reviews/guest-ratings.service.js';
import {
  HostReviewsController,
  PlatformReviewReportsController,
} from './reviews/reviews.controller.js';
import { ReviewsService } from './reviews/reviews.service.js';
import { HostSiteController } from './site/host-site.controller.js';
import { HostSiteService } from './site/host-site.service.js';

@Module({
  imports: [FilesModule, ApplicantsModule, forwardRef(() => MpesaModule)],
  controllers: [
    HostSiteController,
    ListingsController,
    PromoCodesController,
    BookingsController,
    StayPaymentsController,
    StayReceiptsController,
    PublicSiteController,
    StaysJobsController,
    HostReportsController,
    GuestsController,
    CleaningController,
    HostDashboardController,
    HostReviewsController,
    PlatformReviewReportsController,
    CalendarFeedsController,
    CalendarConflictsController,
  ],
  providers: [
    IdNumbers,
    GuestNoticesService,
    HostSiteService,
    ListingsService,
    PromoCodesService,
    BookingsService,
    GuestRegistrationService,
    StayPaymentsService,
    PublicSiteService,
    HostReportsService,
    GuestsService,
    CleaningService,
    HostDashboardService,
    ReviewsService,
    GuestRatingsService,
    CalendarFeedsService,
    { provide: CALENDAR_FETCH_TRANSPORT, useClass: DefaultCalendarFetchTransport },
    JobTokenVerifier,
    JobsGuard,
  ],
  exports: [
    GuestNoticesService,
    HostSiteService,
    ListingsService,
    PromoCodesService,
    BookingsService,
    GuestRegistrationService,
    StayPaymentsService,
    PublicSiteService,
  ],
})
export class StaysModule {}
