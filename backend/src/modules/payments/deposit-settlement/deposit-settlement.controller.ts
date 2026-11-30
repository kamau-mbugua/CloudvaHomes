import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ok } from '../../../common/http/response.js';
import { RequirePermission } from '../../auth/decorators.js';
import {
  ApproveDepositSettlementDto,
  RecordDepositRefundDto,
  SaveDepositSettlementDto,
} from './deposit-settlement.dto.js';
import { DepositSettlementService } from './deposit-settlement.service.js';

/** Phase 14: the move-out deposit statement (staff side). */
@ApiTags('Payments')
@ApiBearerAuth()
@Controller('tenancies')
export class DepositSettlementController {
  constructor(private readonly settlements: DepositSettlementService) {}

  @Get(':id/deposit-settlement')
  @RequirePermission('payments:view')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.settlements.get(id));
  }

  @Put(':id/deposit-settlement')
  @RequirePermission('payments:refund')
  async save(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveDepositSettlementDto) {
    return ok(await this.settlements.save(id, dto));
  }

  @Post(':id/deposit-settlement/send')
  @HttpCode(200)
  @RequirePermission('payments:refund')
  async send(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.settlements.send(id));
  }

  @Post(':id/deposit-settlement/approve')
  @HttpCode(200)
  @RequirePermission('payments:refund')
  async approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveDepositSettlementDto) {
    return ok(await this.settlements.approve(id, dto));
  }

  @Post(':id/deposit-settlement/refund')
  @HttpCode(200)
  @RequirePermission('payments:refund')
  async refund(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RecordDepositRefundDto) {
    return ok(await this.settlements.recordRefund(id, dto));
  }

  @Get(':id/deposit-settlement/pdf')
  @RequirePermission('payments:view')
  @ApiProduces('application/pdf')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const { buffer, filename } = await this.settlements.pdf(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(buffer);
  }
}
