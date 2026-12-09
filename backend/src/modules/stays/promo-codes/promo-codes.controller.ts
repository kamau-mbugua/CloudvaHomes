import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ok } from '../../../common/http/response.js';
import { RequireOrg, RequirePermission } from '../../auth/decorators.js';
import { CreatePromoCodeDto, UpdatePromoCodeDto } from './promo-codes.dto.js';
import { PromoCodesService } from './promo-codes.service.js';

@ApiTags('Stays — Promo codes')
@RequireOrg()
@Controller('host/promo-codes')
export class PromoCodesController {
  constructor(private readonly promos: PromoCodesService) {}

  @Get()
  @RequirePermission('listings:view')
  async list() {
    return ok(await this.promos.list());
  }

  @Post()
  @RequirePermission('listings:update')
  async create(@Body() dto: CreatePromoCodeDto) {
    return ok(await this.promos.create(dto));
  }

  @Patch(':id')
  @RequirePermission('listings:update')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePromoCodeDto) {
    return ok(await this.promos.update(id, dto));
  }

  @Delete(':id')
  @RequirePermission('listings:update')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.promos.remove(id));
  }
}
