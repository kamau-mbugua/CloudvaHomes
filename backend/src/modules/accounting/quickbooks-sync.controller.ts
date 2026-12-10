import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { RequireOrg, RequirePermission } from '../auth/decorators.js';
import {
  QuickBooksAccountsDto,
  QuickBooksCallbackDto,
  QuickBooksConnectDto,
  QuickBooksSettingsDto,
  QuickBooksSyncDto,
} from './quickbooks-sync.dto.js';
import { QuickBooksSyncService } from './quickbooks-sync.service.js';

@ApiTags('accounting')
@RequireOrg()
@Controller('accounting/quickbooks')
export class QuickBooksSyncController {
  constructor(private readonly sync: QuickBooksSyncService) {}

  @Get()
  @RequirePermission('accounting:view')
  async getStatus() {
    return ok(await this.sync.getStatus());
  }

  @Post('connect')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async connect(@Body() dto: QuickBooksConnectDto) {
    return ok(await this.sync.connect(dto));
  }

  @Post('callback')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async callback(@Body() dto: QuickBooksCallbackDto) {
    return ok(await this.sync.callback(dto));
  }

  @Put('settings')
  @RequirePermission('accounting:manage')
  async updateSettings(@Body() dto: QuickBooksSettingsDto) {
    return ok(await this.sync.updateSettings(dto));
  }

  @Get('external-accounts')
  @RequirePermission('accounting:manage')
  async listExternalAccounts() {
    return ok(await this.sync.listExternalAccounts());
  }

  @Put('accounts')
  @RequirePermission('accounting:manage')
  async putAccounts(@Body() dto: QuickBooksAccountsDto) {
    return ok(await this.sync.putAccounts(dto));
  }

  @Post('accounts/match')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async matchAccounts() {
    return ok(await this.sync.matchAccounts());
  }

  @Post('accounts/create')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async createMissingAccounts() {
    return ok(await this.sync.createMissingAccounts());
  }

  @Post('sync')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async requestSync(@Body() dto: QuickBooksSyncDto) {
    return ok(await this.sync.requestSync(dto));
  }

  @Get('runs/:id')
  @RequirePermission('accounting:view')
  async getRunEvents(@Param('id', new ParseUUIDPipe()) id: string) {
    return ok(await this.sync.getRunEvents(id));
  }

  @Post('disconnect')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async disconnect() {
    return ok(await this.sync.disconnect());
  }
}
