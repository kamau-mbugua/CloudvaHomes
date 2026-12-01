import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { sendCsv } from '../../common/http/csv.js';
import { ok } from '../../common/http/response.js';
import { RequirePermission } from '../auth/decorators.js';
import {
  CreateFundDto,
  FundAdjustmentDto,
  FundStatementQueryDto,
  ListFundsQueryDto,
  PreviewBudgetDto,
  SaveBudgetDto,
  UpdateFundDto,
} from './funds.dto.js';
import { FundsService } from './funds.service.js';

@ApiTags('Estate Funds & Budgets')
@ApiBearerAuth()
@Controller('funds')
export class FundsController {
  constructor(private readonly funds: FundsService) {}

  @Get()
  @RequirePermission('charges:view')
  async list(@Query() q: ListFundsQueryDto) {
    return ok(await this.funds.list(q));
  }

  @Post()
  @RequirePermission('charges:update')
  async create(@Body() dto: CreateFundDto) {
    return ok(await this.funds.create(dto));
  }

  @Patch(':id')
  @RequirePermission('charges:update')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateFundDto) {
    return ok(await this.funds.update(id, dto));
  }

  @Post(':id/budgets/preview')
  @HttpCode(200)
  @RequirePermission('charges:view')
  async previewBudget(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PreviewBudgetDto) {
    return ok(await this.funds.previewBudget(id, dto));
  }

  @Put(':id/budgets/:year')
  @RequirePermission('charges:update')
  async saveBudget(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('year', ParseIntPipe) year: number,
    @Body() dto: SaveBudgetDto,
  ) {
    return ok(await this.funds.saveBudget(id, year, dto));
  }

  @Post(':id/adjustments')
  @RequirePermission('charges:update')
  async adjust(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FundAdjustmentDto) {
    return ok(await this.funds.adjust(id, dto));
  }

  @Get(':id/statement')
  @RequirePermission('charges:view')
  async statement(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: FundStatementQueryDto,
    @Headers('accept') accept: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.funds.statement(id, q);
    if (q.format === 'csv' || accept?.includes('text/csv')) {
      const slug = data.fund.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      return sendCsv(
        res,
        `fund-statement-${slug}-${data.from}-to-${data.to}.csv`,
        this.funds.statementCsv(data),
      );
    }
    return ok(data);
  }
}
