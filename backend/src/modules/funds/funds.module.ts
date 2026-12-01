import { Module, type OnModuleInit } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { ExpensesModule } from '../expenses/expenses.module.js';
import { ExpensesService } from '../expenses/expenses.service.js';
import { LedgerService } from '../payments/ledger.service.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { PortfolioModule } from '../portfolio/portfolio.module.js';
import { FundLedgerService } from './fund-ledger.service.js';
import { FundsController } from './funds.controller.js';
import { FundsService } from './funds.service.js';

/**
 * Estate and sectional funds, yearly budgets, apportionment and fund ledgers (phase 16 slice 2).
 * Subscribes to payment allocations and expenses through hooks so payments and expenses stay
 * independent of funds.
 */
@Module({
  imports: [PortfolioModule, BillingModule, PaymentsModule, ExpensesModule],
  controllers: [FundsController],
  providers: [FundsService, FundLedgerService],
  exports: [FundsService, FundLedgerService],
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
