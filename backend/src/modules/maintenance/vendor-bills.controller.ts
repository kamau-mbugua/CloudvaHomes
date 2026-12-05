import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { AppError } from '../../common/errors/app-error.js';
import { ok } from '../../common/http/response.js';
import { ResolvePayoutDto } from '../agency/payouts.dto.js';
import { PayoutsService } from '../agency/payouts.service.js';
import { RequirePermission } from '../auth/decorators.js';
import {
  ListVendorBillsQueryDto,
  PayVendorBillDto,
  VoidVendorBillDto,
} from './vendor-bills.dto.js';
import { VendorBillsService } from './vendor-bills.service.js';

function idemKey(raw?: string) {
  const k = raw?.trim();
  if (k && k.length > 100) {
    throw AppError.validation([{ field: 'Idempotency-Key', message: 'At most 100 characters' }]);
  }
  return k || undefined;
}

@ApiTags('Vendor Bills')
@ApiBearerAuth()
@Controller('vendor-bills')
export class VendorBillsController {
  constructor(
    private readonly bills: VendorBillsService,
    private readonly payouts: PayoutsService,
  ) {}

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

  @Post(':id/payout')
  @HttpCode(200)
  @RequirePermission('vendor-bills:pay')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async sendPayout(@Param('id', ParseUUIDPipe) id: string, @Headers('idempotency-key') k?: string) {
    await this.payouts.sendVendorBill(id, idemKey(k));
    return ok(await this.bills.get(id));
  }

  @Post(':id/payout/resolve')
  @HttpCode(200)
  @RequirePermission('vendor-bills:pay')
  async resolvePayout(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolvePayoutDto) {
    await this.payouts.resolveVendorBill(id, dto);
    return ok(await this.bills.get(id));
  }
}
