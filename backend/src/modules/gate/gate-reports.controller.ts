import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { sendCsv } from '../../common/http/csv.js';
import { ok } from '../../common/http/response.js';
import { RequireOrg, RequirePermission } from '../auth/decorators.js';
import {
  GateDailyReportQueryDto,
  GateInsideAtQueryDto,
  GateLogExportQueryDto,
} from './gate.dto.js';
import { GateReportsService } from './gate-reports.service.js';

@ApiTags('Gate reports')
@ApiBearerAuth()
@RequireOrg()
@RequirePermission('gate:view', 'reports:view')
@Controller('gate/reports')
export class GateReportsController {
  constructor(private readonly reports: GateReportsService) {}

  @Get('inside-at')
  async insideAt(@Query() q: GateInsideAtQueryDto, @Res({ passthrough: true }) res: Response) {
    if (q.format === 'csv') {
      const { filename, csv } = await this.reports.insideAtCsv(q);
      return sendCsv(res, filename, csv);
    }
    const data = await this.reports.insideAt(q);
    return ok({
      property: data.property,
      at: data.at,
      rows: data.rows,
      notMarkedOutOlder: data.notMarkedOutOlder,
    });
  }

  @Get('daily')
  async daily(@Query() q: GateDailyReportQueryDto, @Res({ passthrough: true }) res: Response) {
    if (q.format === 'csv') {
      const { filename, csv } = await this.reports.dailyCsv(q);
      return sendCsv(res, filename, csv);
    }
    const data = await this.reports.daily(q);
    return ok({
      from: data.from,
      to: data.to,
      rows: data.rows,
      totals: data.totals,
    });
  }

  @Get('log')
  async log(@Query() q: GateLogExportQueryDto, @Res({ passthrough: true }) res: Response) {
    const { filename, csv } = await this.reports.exportLog(q);
    return sendCsv(res, filename, csv);
  }
}
