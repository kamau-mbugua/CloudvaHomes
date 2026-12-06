import { Module } from '@nestjs/common';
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
  controllers: [
    PublicVisitorPassesController,
    GateController,
    StaffVisitorsController,
    PublicWalkInsController,
    GateWalkInsController,
    StaffWalkInsController,
    GateReportsController,
  ],
  providers: [GateService, WalkInsService, GateReportsService],
  exports: [GateService, WalkInsService, GateReportsService],
})
export class GateModule {}
