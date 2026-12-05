import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { PayoutDto } from '../agency/agency.dto.js';
import { RequirePermission } from '../auth/decorators.js';
import { CreateVendorDto, ListVendorsQueryDto, UpdateVendorDto } from './maintenance.dto.js';
import { VendorsService } from './vendors.service.js';

@ApiTags('Maintenance')
@ApiBearerAuth()
@Controller('vendors')
export class VendorsController {
  constructor(private readonly vendors: VendorsService) {}

  @Get()
  @RequirePermission('maintenance:view')
  list(@Query() q: ListVendorsQueryDto) {
    return this.vendors.list(q);
  }

  @Get(':id')
  @RequirePermission('maintenance:view')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.vendors.get(id));
  }

  @Post()
  @RequirePermission('maintenance:update')
  async create(@Body() dto: CreateVendorDto) {
    return ok(await this.vendors.create(dto));
  }

  @Patch(':id')
  @RequirePermission('maintenance:update')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateVendorDto) {
    return ok(await this.vendors.update(id, dto));
  }

  @Get(':id/payout')
  @RequirePermission('expenses:update')
  async getPayout(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.vendors.getPayout(id));
  }

  @Put(':id/payout')
  @RequirePermission('expenses:update')
  async setPayout(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PayoutDto) {
    return ok(await this.vendors.setPayout(id, dto));
  }

  @Delete(':id/payout')
  @RequirePermission('expenses:update')
  async removePayout(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.vendors.removePayout(id));
  }
}
