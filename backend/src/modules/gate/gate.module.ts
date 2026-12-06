import { Module } from '@nestjs/common';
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
  ],
  providers: [GateService, WalkInsService],
  exports: [GateService, WalkInsService],
})
export class GateModule {}
