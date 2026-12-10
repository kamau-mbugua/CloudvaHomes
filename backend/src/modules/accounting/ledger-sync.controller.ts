import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { RequireOrg, RequirePermission } from '../auth/decorators.js';
import {
  LedgerAccountsDto,
  LedgerConnectDto,
  LedgerSettingsDto,
  LedgerSyncDto,
  QuickBooksCallbackDto,
  XeroCallbackDto,
} from './ledger-sync.dto.js';
import { LedgerSyncService } from './ledger-sync.service.js';

@ApiTags('accounting')
@RequireOrg()
@Controller('accounting/ledger')
export class LedgerSyncController {
  constructor(private readonly sync: LedgerSyncService) {}

  @Get()
  @RequirePermission('accounting:view')
  async getStatus() {
    return ok(await this.sync.getStatus());
  }

  @Put('settings')
  @RequirePermission('accounting:manage')
  async updateSettings(@Body() dto: LedgerSettingsDto) {
    return ok(await this.sync.updateSettings(dto));
  }

  @Get('external-accounts')
  @RequirePermission('accounting:manage')
  async listExternalAccounts() {
    return ok(await this.sync.listExternalAccounts());
  }

  @Put('accounts')
  @RequirePermission('accounting:manage')
  async putAccounts(@Body() dto: LedgerAccountsDto) {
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
  async requestSync(@Body() dto: LedgerSyncDto) {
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

@ApiTags('accounting')
@RequireOrg()
@Controller('accounting/quickbooks')
export class QuickBooksConnectController {
  constructor(private readonly sync: LedgerSyncService) {}

  @Post('connect')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async connect(@Body() dto: LedgerConnectDto) {
    return ok(await this.sync.connect('QUICKBOOKS', dto));
  }

  @Post('callback')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async callback(@Body() dto: QuickBooksCallbackDto) {
    return ok(await this.sync.callback('QUICKBOOKS', dto));
  }
}

@ApiTags('accounting')
@RequireOrg()
@Controller('accounting/xero')
export class XeroConnectController {
  constructor(private readonly sync: LedgerSyncService) {}

  @Post('connect')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async connect(@Body() dto: LedgerConnectDto) {
    return ok(await this.sync.connect('XERO', dto));
  }

  @Post('callback')
  @HttpCode(200)
  @RequirePermission('accounting:manage')
  async callback(@Body() dto: XeroCallbackDto) {
    return ok(await this.sync.callback('XERO', dto));
  }
}
