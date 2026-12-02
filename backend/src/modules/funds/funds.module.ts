import { Module, type OnModuleInit } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { ExpensesModule } from '../expenses/expenses.module.js';
import { ExpensesService } from '../expenses/expenses.service.js';
import { JobTokenVerifier, JobsGuard } from '../jobs/job-auth.js';
import { LedgerService } from '../payments/ledger.service.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { PortfolioModule } from '../portfolio/portfolio.module.js';
import { FundLedgerService } from './fund-ledger.service.js';
import { FundsController } from './funds.controller.js';
import { FundsService } from './funds.service.js';
import { LeviesController, LevyJobsController } from './levies.controller.js';
import { LeviesService } from './levies.service.js';

/**
 * Estate and sectional funds, yearly budgets, apportionment, special levies and fund ledgers
 * (phase 16 slices 2 & 3). Subscribes to payment allocations and expenses through hooks so
 * payments and expenses stay independent of funds.
 */
@Module({
  imports: [PortfolioModule, BillingModule, PaymentsModule, ExpensesModule],
  controllers: [FundsController, LeviesController, LevyJobsController],
  providers: [FundsService, FundLedgerService, LeviesService, JobTokenVerifier, JobsGuard],
  exports: [FundsService, FundLedgerService, LeviesService],
})
export class FundsModule implements OnModuleInit {
  constructor(
    private readonly ledger: LedgerService,
    private readonly expenses: ExpensesService,
    private readonly fundLedger: FundLedgerService,
  ) {}

  onModuleInit() {
    this.ledger.onAllocated((tx, e) => this.fundLedger.onAllocated(tx, e));
    this.expenses.onChanged((tx, c) => this.fundLedger.onExpenseChanged(tx, c));
  }
}
