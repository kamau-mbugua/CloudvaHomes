import { Body, Controller, Delete, Get, HttpCode, Param, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiTags } from '@nestjs/swagger';
import { AppError } from '../../common/errors/app-error.js';
import { PaginationQueryDto } from '../../common/http/pagination.js';
import { ok } from '../../common/http/response.js';
import type { ApprovalRuleKind } from '../../generated/prisma/client.js';
import { RequireOrg, RequirePermission } from '../auth/decorators.js';
import { APPROVAL_RULE_KINDS } from './approval-rules.math.js';
import { SetApprovalRuleDto } from './approvals.dto.js';
import { ApprovalsService } from './approvals.service.js';

function parseRuleKind(raw: string): ApprovalRuleKind {
  if ((APPROVAL_RULE_KINDS as readonly string[]).includes(raw)) {
    return raw as ApprovalRuleKind;
  }
  throw AppError.fieldInvalid(
    'kind',
    'Choose REMITTANCE, DEPOSIT_REFUND, WORK_ORDER or BOOKS_UNLOCK',
  );
}

@ApiTags('Approvals')
@ApiBearerAuth()
@Controller()
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get('approval-rules')
  @RequirePermission('settings:view')
  async listRules() {
    return ok(await this.approvals.listRules());
  }

  @Put('approval-rules/:kind')
  @ApiParam({ name: 'kind', enum: APPROVAL_RULE_KINDS })
  @RequirePermission('settings:update')
  async setRule(@Param('kind') rawKind: string, @Body() dto: SetApprovalRuleDto) {
    return ok(await this.approvals.setRule(parseRuleKind(rawKind), dto));
  }

  @Delete('approval-rules/:kind')
  @HttpCode(204)
  @ApiParam({ name: 'kind', enum: APPROVAL_RULE_KINDS })
  @RequirePermission('settings:update')
  async removeRule(@Param('kind') rawKind: string) {
    await this.approvals.removeRule(parseRuleKind(rawKind));
  }

  @Get('approvals')
  @RequireOrg()
  async listPending(@Query() q: PaginationQueryDto) {
    return this.approvals.listPending(q);
  }
}
