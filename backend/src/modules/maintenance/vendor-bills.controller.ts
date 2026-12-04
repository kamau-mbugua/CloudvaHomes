import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { RequirePermission } from '../auth/decorators.js';
import {
  ListVendorBillsQueryDto,
  PayVendorBillDto,
  VoidVendorBillDto,
} from './vendor-bills.dto.js';
import { VendorBillsService } from './vendor-bills.service.js';

@ApiTags('Vendor Bills')
@ApiBearerAuth()
@Controller('vendor-bills')
export class VendorBillsController {
  constructor(private readonly bills: VendorBillsService) {}

  @Get()
  @RequirePermission('expenses:view')
  list(@Query() q: ListVendorBillsQueryDto) {
    return this.bills.list(q);
  }

  @Get(':id')
  @RequirePermission('expenses:view')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.bills.get(id));
  }

  @Post(':id/pay')
  @HttpCode(200)
  @RequirePermission('expenses:update')
  async pay(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PayVendorBillDto) {
    return ok(await this.bills.pay(id, dto));
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermission('expenses:update')
  async void(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidVendorBillDto) {
    return ok(await this.bills.void(id, dto));
  }
}
