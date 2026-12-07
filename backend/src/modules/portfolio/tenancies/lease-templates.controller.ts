import {
  Body,
  Controller,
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
import {
  CreateLeaseTemplateDto,
  ListLeaseTemplatesQueryDto,
  UpdateLeaseTemplateDto,
} from './lease-templates.dto.js';
import { LeaseTemplatesService } from './lease-templates.service.js';

@ApiTags('Lease templates')
@ApiBearerAuth()
@Controller('lease-templates')
export class LeaseTemplatesController {
  constructor(private readonly templates: LeaseTemplatesService) {}

  @Get('built-in')
  @RequirePermission('tenancies:view')
  async builtIn() {
    return ok(await this.templates.builtIn());
  }

  @Get()
  @RequirePermission('tenancies:view')
  async list(@Query() q: ListLeaseTemplatesQueryDto) {
    return ok(await this.templates.list(q));
  }

  @Get(':id')
  @RequirePermission('tenancies:view')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.templates.get(id));
  }

  @Post()
  @RequirePermission('settings:update')
  async create(@Body() dto: CreateLeaseTemplateDto) {
    return ok(await this.templates.create(dto));
  }

  @Patch(':id')
  @RequirePermission('settings:update')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLeaseTemplateDto) {
    return ok(await this.templates.update(id, dto));
  }

  @Post(':id/default')
  @HttpCode(200)
  @RequirePermission('settings:update')
  async setDefault(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.templates.setDefault(id));
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermission('settings:update')
  async archive(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.templates.archive(id));
  }
}
