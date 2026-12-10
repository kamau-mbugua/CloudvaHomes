import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { ConfigModule, ENV } from './config/config.module.js';
import type { Env } from './config/env.js';
import { buildLoggerOptions } from './common/logging/logger.options.js';
import { HealthController } from './health/health.controller.js';
import { IdentityModule } from './modules/identity.module.js';
import { AccountingModule } from './modules/accounting/accounting.module.js';
import { AgencyModule } from './modules/agency/agency.module.js';
import { ApiKeysModule } from './modules/api-keys/api-keys.module.js';
import { ApplicantsModule } from './modules/applicants/applicants.module.js';
import { ApprovalsModule } from './modules/approvals/approvals.module.js';
import { BillingModule } from './modules/billing/billing.module.js';
import { ExpensesModule } from './modules/expenses/expenses.module.js';
import { FundsModule } from './modules/funds/funds.module.js';
import { GateModule } from './modules/gate/gate.module.js';
import { MaintenanceModule } from './modules/maintenance/maintenance.module.js';
import { BanksModule } from './modules/banks/banks.module.js';
import { MpesaModule } from './modules/mpesa/mpesa.module.js';
import { PlatformModule } from './modules/platform/platform.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { TenantPortalModule } from './modules/tenant-portal/tenant-portal.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { ReceiptsModule } from './modules/receipts/receipts.module.js';
import { PortfolioModule } from './modules/portfolio/portfolio.module.js';
import { PublicApiModule } from './modules/public-api/public-api.module.js';
import { StaysModule } from './modules/stays/stays.module.js';
import { VacanciesModule } from './modules/vacancies/vacancies.module.js';
import { WebhookOutboxModule } from './modules/webhooks/webhook-outbox.service.js';
import { WebhooksModule } from './modules/webhooks/webhooks.module.js';
import { PartnersModule } from './modules/partners/partners.module.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({ inject: [ENV], useFactory: (env: Env) => buildLoggerOptions(env) }),
    PrismaModule,
    WebhookOutboxModule,
    IdentityModule,
    PortfolioModule,
    StaysModule,
    BillingModule,
    ApprovalsModule,
    ApplicantsModule,
    VacanciesModule,
    PaymentsModule,
    ReceiptsModule,
    MpesaModule,
    ExpensesModule,
    FundsModule,
    GateModule,
    MaintenanceModule,
    ReportsModule,
    AccountingModule,
    AgencyModule,
    TenantPortalModule,
    PlatformModule,
    BanksModule,
    ApiKeysModule,
    PublicApiModule,
    WebhooksModule,
    PartnersModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
