import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { JobsGuard, JobTokenVerifier } from '../jobs/job-auth.js';
import { PortfolioModule } from '../portfolio/portfolio.module.js';
import { ApplicantJobsController } from './applicant-jobs.controller.js';
import { ApplicantPurgeService } from './applicant-purge.service.js';
import { ApplicantsController } from './applicants.controller.js';
import { ApplicantsService } from './applicants.service.js';
import { PublicApplicationsController } from './public-applications.controller.js';

@Module({
  imports: [FilesModule, PortfolioModule],
  controllers: [ApplicantsController, PublicApplicationsController, ApplicantJobsController],
  providers: [ApplicantsService, ApplicantPurgeService, JobTokenVerifier, JobsGuard],
  exports: [ApplicantsService, ApplicantPurgeService],
})
export class ApplicantsModule {}
