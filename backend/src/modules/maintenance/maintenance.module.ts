import { Module, type OnModuleInit } from '@nestjs/common';
import { AgencyModule } from '../agency/agency.module.js';
import { PayoutsService } from '../agency/payouts.service.js';
import { BillingModule } from '../billing/billing.module.js';
import { ExpensesModule } from '../expenses/expenses.module.js';
import { FilesModule } from '../files/files.module.js';
import { JobsGuard, JobTokenVerifier } from '../jobs/job-auth.js';
import { PortfolioModule } from '../portfolio/portfolio.module.js';
import { MaintenanceController, PublicVendorJobsController } from './maintenance.controller.js';
import { MaintenanceService } from './maintenance.service.js';
import { OwnerWorkOrdersController } from './owner-work-orders.controller.js';
import { PlannedJobsController, PlannedJobsInternalController } from './planned-jobs.controller.js';
import { PlannedJobsService } from './planned-jobs.service.js';
import { TaskPushesController } from './task-pushes.controller.js';
import { TaskPushesService } from './task-pushes.service.js';
import { VendorBillsController } from './vendor-bills.controller.js';
import { VendorBillsService } from './vendor-bills.service.js';
import { VendorsController } from './vendors.controller.js';
import { VendorsService } from './vendors.service.js';
import { PublicWorkOrdersController, WorkOrdersController } from './work-orders.controller.js';
import { WorkOrdersService } from './work-orders.service.js';

@Module({
  imports: [PortfolioModule, FilesModule, ExpensesModule, BillingModule, AgencyModule],
  controllers: [
    MaintenanceController,
    PublicVendorJobsController,
    VendorsController,
    WorkOrdersController,
    PublicWorkOrdersController,
    OwnerWorkOrdersController,
    VendorBillsController,
    TaskPushesController,
    PlannedJobsController,
    PlannedJobsInternalController,
  ],
  providers: [
    MaintenanceService,
    VendorsService,
    WorkOrdersService,
    VendorBillsService,
    TaskPushesService,
    PlannedJobsService,
    JobTokenVerifier,
    JobsGuard,
  ],
  exports: [MaintenanceService],
})
export class MaintenanceModule implements OnModuleInit {
  constructor(
    private readonly payouts: PayoutsService,
    private readonly vendorBills: VendorBillsService,
  ) {}

  onModuleInit() {
    this.payouts.onVendorBillResult((tx, e) => this.vendorBills.handlePayoutResult(tx, e));
  }
}
