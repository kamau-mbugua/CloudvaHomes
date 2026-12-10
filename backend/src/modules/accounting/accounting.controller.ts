import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ok } from '../../common/http/response.js';
import { RequireOrg, RequirePermission } from '../auth/decorators.js';
import {
  ExportJournalQueryDto,
  LockPeriodDto,
  PeriodQueryDto,
  PutChartDto,
  UnlockPeriodDto,
} from './accounting.dto.js';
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

  @Get('export')
  @RequirePermission('accounting:view')
  async exportJournal(@Query() q: ExportJournalQueryDto, @Res() res: Response) {
    const file = await this.accounting.exportJournal(q);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(file.body);
  }

  @Get('exports')
  @RequirePermission('accounting:view')
  async listExports(@Query() q: PeriodQueryDto) {
    return ok(await this.accounting.listExports(q.period));
  }

  @Get('locks')
  @RequirePermission('accounting:view')
  async listLocks() {
    return ok(await this.accounting.listLocks());
  }

  @Post('locks')
  @RequirePermission('accounting:manage')
  async lock(@Body() dto: LockPeriodDto) {
    return ok(await this.accounting.lock(dto));
  }

  @Post('unlock')
  @RequirePermission('accounting:manage')
  async unlock(@Body() dto: UnlockPeriodDto) {
    return ok(await this.accounting.unlock(dto));
  }

  @Post('unlock/:id/approve')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async approveUnlock(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.accounting.approveUnlock(id));
  }

  @Post('unlock/:id/reject')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async rejectUnlock(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.accounting.rejectUnlock(id));
  }
}
