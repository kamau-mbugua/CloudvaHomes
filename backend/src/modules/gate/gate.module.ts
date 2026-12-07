import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { JobsGuard, JobTokenVerifier } from '../jobs/job-auth.js';
import { GateJobsController } from './gate-jobs.controller.js';
import { GateLogPurgeService } from './gate-log-purge.service.js';
import { GateReportsController } from './gate-reports.controller.js';
import { GateReportsService } from './gate-reports.service.js';
import {
  GateController,
  PublicVisitorPassesController,
  StaffVisitorsController,
} from './gate.controller.js';
import { GateService } from './gate.service.js';
import {
  GateWalkInsController,
  PublicWalkInsController,
  StaffWalkInsController,
} from './walk-ins.controller.js';
import { WalkInsService } from './walk-ins.service.js';

@Module({
  imports: [FilesModule],
  controllers: [
    PublicVisitorPassesController,
    GateController,
    StaffVisitorsController,
    PublicWalkInsController,
    GateWalkInsController,
    StaffWalkInsController,
    GateReportsController,
    GateJobsController,
  ],
  providers: [
    GateService,
    WalkInsService,
    GateReportsService,
    GateLogPurgeService,
    JobTokenVerifier,
    JobsGuard,
  ],
  exports: [GateService, WalkInsService, GateReportsService, GateLogPurgeService],
})
export class GateModule {}
