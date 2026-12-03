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
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { OwnerOnly, RequireOrg } from '../auth/decorators.js';
import { CreateApiKeyDto, UpdateApiKeyDto } from './api-keys.dto.js';
import { ApiKeysService } from './api-keys.service.js';

@ApiTags('API Keys')
@ApiBearerAuth()
@RequireOrg()
@OwnerOnly()
@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly apiKeys: ApiKeysService) {}

  @Get()
  async list() {
    return ok(await this.apiKeys.list());
  }

  @Get('scopes')
  async scopes() {
    return ok(await this.apiKeys.listScopes());
  }

  @Post()
  async create(@Body() dto: CreateApiKeyDto) {
    return ok(await this.apiKeys.create(dto));
  }

  @Patch(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateApiKeyDto) {
    return ok(await this.apiKeys.update(id, dto));
  }

  @Post(':id/rotate')
  @HttpCode(200)
  async rotate(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.apiKeys.rotate(id));
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.apiKeys.revoke(id);
  }
}
