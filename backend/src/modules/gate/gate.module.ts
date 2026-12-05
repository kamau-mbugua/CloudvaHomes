import { Module } from '@nestjs/common';
import {
  GateController,
  PublicVisitorPassesController,
  StaffVisitorsController,
} from './gate.controller.js';
import { GateService } from './gate.service.js';

@Module({
  controllers: [PublicVisitorPassesController, GateController, StaffVisitorsController],
  providers: [GateService],
  exports: [GateService],
})
export class GateModule {}
