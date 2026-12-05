import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import type { Response } from 'express';
import { IsDateOnly } from '../../common/dates/date-only.js';
import { sendCsv } from '../../common/http/csv.js';
import { ok } from '../../common/http/response.js';
import { RequireAnyPermission, RequirePermission } from '../auth/decorators.js';
import { periodOf, todayInNairobi } from '../billing/billing-math.js';
import { IsPeriod } from '../billing/billing.dto.js';
import { ReportsService } from './reports.service.js';

class TodayQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}

class FormatDto {
  @ApiPropertyOptional({ enum: ['json', 'csv'] })
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}

class DashboardQueryDto {
  @IsPeriod({ optional: true })
  @IsOptional()
  period?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}

class RentalIncomeTaxQueryDto {
  @IsPeriod({ optional: true })
  @IsOptional()
  period?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  landlordId?: string;

  @ApiPropertyOptional({ enum: ['json', 'csv'] })
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';
}

class WithholdingTaxQueryDto {
  @IsPeriod({ optional: true })
  @IsOptional()
  period?: string;

  @ApiPropertyOptional({ enum: ['json', 'csv'] })
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';
}

class PnlQueryDto extends FormatDto {
  @IsPeriod({ optional: true })
  @IsOptional()
  from?: string;

  @IsPeriod({ optional: true })
  @IsOptional()
  to?: string;
}

class VacancyReportQueryDto extends FormatDto {
  @IsDateOnly({ optional: true })
  @IsOptional()
  from?: string;

  @IsDateOnly({ optional: true })
  @IsOptional()
  to?: string;

  @ApiPropertyOptional({ enum: ['units', 'vacancies'] })
  @IsOptional()
  @IsIn(['units', 'vacancies'])
  part?: 'units' | 'vacancies';
}

@ApiTags('Reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('today')
  @RequireAnyPermission('meters:view', 'tenancies:view', 'maintenance:view')
  async today(@Query() q: TodayQueryDto) {
    return ok(await this.reports.today(q.propertyId));
  }

  @Get('dashboard')
  @RequirePermission('reports:view')
  async dashboard(@Query() q: DashboardQueryDto) {
    return ok(await this.reports.dashboard(q.period, q.propertyId));
  }

  /** Months `from`–`to` (default: this month). `?format=csv` downloads it. */
  @Get('property-pnl')
  @RequirePermission('reports:view')
  async pnl(@Query() q: PnlQueryDto, @Res({ passthrough: true }) res: Response) {
    const month = periodOf(todayInNairobi());
    const r = await this.reports.propertyPnl({
      from: q.from ?? q.to ?? month,
      to: q.to ?? q.from ?? month,
      propertyId: q.propertyId,
    });
    return q.format === 'csv'
      ? sendCsv(res, `profit-and-loss-${r.from}-to-${r.to}.csv`, this.reports.pnlCsv(r))
      : ok(r);
  }

  /** Monthly rental income tax (MRI) estimate: residential rent received (phase 13). */
  @Get('rental-income-tax')
  @RequirePermission('reports:view')
  async rentalIncomeTax(
    @Query() q: RentalIncomeTaxQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const r = await this.reports.rentalIncomeTax({
      period: q.period ?? periodOf(todayInNairobi()),
      landlordId: q.landlordId,
    });
    return q.format === 'csv'
      ? sendCsv(res, `rental-income-tax-${r.period}.csv`, this.reports.rentalIncomeTaxCsv(r))
      : ok(r);
  }

  /** Monthly withholding tax report on paid vendor bills (phase 18, slice 4). */
  @Get('withholding-tax')
  @RequirePermission('reports:view')
  async withholdingTax(
    @Query() q: WithholdingTaxQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const r = await this.reports.withholdingTax(q.period ?? periodOf(todayInNairobi()));
    return q.format === 'csv'
      ? sendCsv(res, `withholding-tax-${r.period}.csv`, this.reports.withholdingTaxCsv(r))
      : ok(r);
  }

  @Get('arrears')
  @RequirePermission('reports:view')
  async arrears(@Query() q: FormatDto, @Res({ passthrough: true }) res: Response) {
    const r = await this.reports.arrears(q);
    return q.format === 'csv'
      ? sendCsv(res, `arrears-${r.asOf}.csv`, this.reports.arrearsCsv(r))
      : ok(r);
  }

  @Get('occupancy')
  @RequirePermission('reports:view')
  async occupancy(@Query() q: FormatDto, @Res({ passthrough: true }) res: Response) {
    const r = await this.reports.occupancy(q);
    return q.format === 'csv'
      ? sendCsv(res, `occupancy-${todayInNairobi()}.csv`, this.reports.occupancyCsv(r))
      : ok(r);
  }

  @Get('vacancies')
  @RequirePermission('reports:view')
  async vacancies(@Query() q: VacancyReportQueryDto, @Res({ passthrough: true }) res: Response) {
    const r = await this.reports.vacancies(q);
    if (q.format === 'csv') {
      const part = q.part ?? 'vacancies';
      const filename =
        part === 'units'
          ? `vacancies-units-${r.from}-to-${r.to}.csv`
          : `vacancies-${r.from}-to-${r.to}.csv`;
      const csv = part === 'units' ? this.reports.vacancyUnitsCsv(r) : this.reports.vacanciesCsv(r);
      return sendCsv(res, filename, csv);
    }
    return ok(r);
  }
}
