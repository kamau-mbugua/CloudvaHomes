import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { RequireOrg, RequirePermission } from '../auth/decorators.js';
import { PeriodQueryDto, PutChartDto } from './accounting.dto.js';
import { AccountingService } from './accounting.service.js';

@ApiTags('Accounting')
@ApiBearerAuth()
@RequireOrg()
@Controller('accounting')
export class AccountingController {
  constructor(private readonly accounting: AccountingService) {}

  @Get('chart')
  @RequirePermission('accounting:view')
  async getChart() {
    return ok(await this.accounting.getChart());
  }

  @Put('chart')
  @RequirePermission('accounting:manage')
  async putChart(@Body() dto: PutChartDto) {
    return ok(await this.accounting.putChart(dto));
  }

  @Get('journal')
  @RequirePermission('accounting:view')
  async getJournal(@Query() q: PeriodQueryDto) {
    return ok(await this.accounting.getJournal(q.period));
  }

  @Get('trial-balance')
  @RequirePermission('accounting:view')
  async getTrialBalance(@Query() q: PeriodQueryDto) {
    return ok(await this.accounting.getTrialBalance(q.period));
  }
}
