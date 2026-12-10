import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../../common/http/response.js';
import { RequirePermission } from '../../auth/decorators.js';
import { CreateLandlordDto, ListLandlordsQueryDto, UpdateLandlordDto } from './landlords.dto.js';
import { LandlordsService } from './landlords.service.js';

@ApiTags('Landlords')
@ApiBearerAuth()
@Controller('landlords')
export class LandlordsController {
  constructor(private readonly landlords: LandlordsService) {}

  @Get()
  @RequirePermission('landlords:view')
  list(@Query() q: ListLandlordsQueryDto) {
    return this.landlords.list(q);
  }

  @Post()
  @RequirePermission('landlords:create')
  async create(@Body() dto: CreateLandlordDto) {
    return ok(await this.landlords.create(dto));
  }

  @Get(':id')
  @RequirePermission('landlords:view')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.landlords.get(id));
  }

  /** The full ID number. Every call is written to the audit log. */
  @Get(':id/id-number')
  @RequirePermission('landlords:view')
  async idNumber(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.landlords.revealIdNumber(id));
  }

  @Patch(':id')
  @RequirePermission('landlords:update')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLandlordDto) {
    return ok(await this.landlords.update(id, dto));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('landlords:delete')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.landlords.remove(id);
  }

  /** Agency view of landlord financing availability and latest request (Phase 23, slice 6). */
  @Get(':id/financing')
  @RequirePermission('landlords:view')
  async financing(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.landlords.getFinancing(id));
  }

  /** Suggest a rent advance to a landlord (Phase 23, slice 6; requires step-up). */
  @Post(':id/financing-requests')
  @HttpCode(201)
  @RequirePermission('landlords:update')
  async requestFinancing(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.landlords.requestFinancing(id));
  }

  /** Cancel an open landlord financing request (Phase 23, slice 6). */
  @Post(':id/financing-requests/:requestId/cancel')
  @HttpCode(200)
  @RequirePermission('landlords:update')
  async cancelFinancingRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ) {
    return ok(await this.landlords.cancelFinancingRequest(id, requestId));
  }
}
