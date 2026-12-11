import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeController, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AppError } from '../../common/errors/app-error.js';
import { sendCsv } from '../../common/http/csv.js';
import { ok } from '../../common/http/response.js';
import { ResolvePayoutDto } from '../agency/payouts.dto.js';
import { PayoutsService } from '../agency/payouts.service.js';
import {
  OwnerOnly,
  PlatformAdminOnly,
  Public,
  RequireOrg,
  RequirePermission,
} from '../auth/decorators.js';
import { JobsGuard } from '../jobs/job-auth.js';
import { LandlordPartnersService } from './landlord-partners.service.js';
import { PartnerApiGuard, type PartnerRequest } from './partner-api.guard.js';
import { PartnerReferralsJobService } from './partner-referrals-job.service.js';
import {
  CancelReferralPolicyDto,
  CommissionReportQueryDto,
  CreateOwnerReferralDto,
  CreatePartnerDto,
  CreateTenantReferralDto,
  EndRepaymentPlanDto,
  ListLenderPaymentsQueryDto,
  ListReferralsQueryDto,
  PayLenderPaymentDto,
  PreviewOwnerPartnerOfferQueryDto,
  PreviewPartnerOfferQueryDto,
  PutOrgFinancialProductDto,
  RecordReferralOutcomeDto,
  ReportReferralPaymentDto,
  ReportReferralPolicyDto,
  ReportRepaymentPlanDto,
  UpdatePartnerDto,
} from './partners.dto.js';
import { PartnersService } from './partners.service.js';
import { TenantPartnersService } from './tenant-partners.service.js';

@ApiTags('Platform — Partners')
@ApiBearerAuth()
@PlatformAdminOnly()
@Controller('platform/partners')
export class PlatformPartnersController {
  constructor(private readonly partners: PartnersService) {}

  @Get()
  async list() {
    return ok(await this.partners.listPartners());
  }

  @Post()
  async create(@Body() dto: CreatePartnerDto) {
    return ok(await this.partners.createPartner(dto));
  }

  @Get('commission')
  async commission(
    @Query() q: CommissionReportQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const report = await this.partners.commissionReport(q);
    if (q.format === 'csv') {
      return sendCsv(
        res,
        `partner-commission-${report.from}-to-${report.to}.csv`,
        this.partners.commissionReportCsv(report),
      );
    }
    return ok(report);
  }

  @Get('referrals')
  async listReferrals(@Query() q: ListReferralsQueryDto) {
    return ok(await this.partners.listReferralsForAdmin(q));
  }

  @Post('referrals/:id/download')
  @HttpCode(200)
  async downloadReferral(@Param('id', new ParseUUIDPipe()) id: string) {
    return ok(await this.partners.downloadManualReferral(id));
  }

  @Post('referrals/:id/outcome')
  @HttpCode(200)
  async recordOutcome(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: RecordReferralOutcomeDto,
  ) {
    return ok(await this.partners.recordManualOutcome(id, dto));
  }

  @Post('referrals/:id/payment')
  @HttpCode(200)
  async recordPayment(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReportReferralPaymentDto,
  ) {
    return ok(await this.partners.recordManualPayment(id, dto));
  }

  @Post('referrals/:id/policy')
  @HttpCode(200)
  async recordPolicy(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReportReferralPolicyDto,
  ) {
    return ok(await this.partners.recordManualPolicy(id, dto));
  }

  @Post('referrals/:id/policy/cancel')
  @HttpCode(200)
  async cancelPolicy(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CancelReferralPolicyDto,
  ) {
    return ok(await this.partners.cancelManualPolicy(id, dto));
  }

  @Patch(':id')
  async update(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdatePartnerDto) {
    return ok(await this.partners.updatePartner(id, dto));
  }

  @Post(':id/enable')
  @HttpCode(200)
  async enable(@Param('id', new ParseUUIDPipe()) id: string) {
    return ok(await this.partners.enablePartner(id));
  }

  @Post(':id/disable')
  @HttpCode(200)
  async disable(@Param('id', new ParseUUIDPipe()) id: string) {
    return ok(await this.partners.disablePartner(id));
  }

  @Post(':id/signing-secret')
  @HttpCode(200)
  async rotateSigningSecret(@Param('id', new ParseUUIDPipe()) id: string) {
    return ok(await this.partners.rotateSigningSecret(id));
  }

  @Post(':id/inbound-key')
  @HttpCode(200)
  async rotateInboundKey(@Param('id', new ParseUUIDPipe()) id: string) {
    return ok(await this.partners.rotateInboundKey(id));
  }
}

@ApiTags('Organisation')
@ApiBearerAuth()
@RequireOrg()
@Controller('organization/financial-products')
export class OrgFinancialProductsController {
  constructor(private readonly partners: PartnersService) {}

  @Get()
  @RequirePermission('settings:view')
  async list() {
    return ok(await this.partners.getOrgFinancialProducts());
  }

  @Put()
  @OwnerOnly()
  async set(@Body() dto: PutOrgFinancialProductDto) {
    return ok(await this.partners.setOrgFinancialProduct(dto));
  }
}

@ApiTags('Tenant portal — Partner offers')
@ApiBearerAuth()
@Controller('tenant/accounts')
export class TenantPartnerOffersController {
  constructor(private readonly tenantPartners: TenantPartnersService) {}

  @Get(':id/partner-offers')
  async listOffers(@Param('id', new ParseUUIDPipe()) id: string) {
    return ok(await this.tenantPartners.listOffers(id));
  }

  @Get(':id/partner-offers/preview')
  async previewOffer(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() q: PreviewPartnerOfferQueryDto,
  ) {
    return ok(
      await this.tenantPartners.previewOffer(id, q.product, {
        invoiceId: q.invoiceId,
        tenancyId: q.tenancyId,
        requestId: q.requestId,
      }),
    );
  }

  @Post(':id/partner-offers/requests/:requestId/decline')
  @HttpCode(200)
  async declineConsentRequest(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
  ) {
    return ok(await this.tenantPartners.declineConsentRequest(id, requestId));
  }

  @Post(':id/partner-offers/referrals')
  async createReferral(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateTenantReferralDto,
    @Req() req: Request,
  ) {
    return ok(
      await this.tenantPartners.createReferral(id, dto, {
        ip: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
      }),
    );
  }

  @Get(':id/consents')
  async listConsents(@Param('id', new ParseUUIDPipe()) id: string) {
    return ok(await this.tenantPartners.listConsents(id));
  }

  @Post(':id/consents/:consentId/withdraw')
  @HttpCode(200)
  async withdrawConsent(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('consentId', new ParseUUIDPipe()) consentId: string,
  ) {
    return ok(await this.tenantPartners.withdrawConsent(id, consentId));
  }
}

/**
 * Owner-portal partner offers and consent routes (`/api/v1/owner/landlords/:id/...`).
 * Authorised exclusively via `OwnerService.as` (landlord ownership), keeping every other
 * owner-portal route strictly read-only.
 */
@ApiTags('Owner portal — Partner offers')
@ApiBearerAuth()
@Controller('owner/landlords')
export class OwnerPartnerOffersController {
  constructor(private readonly landlordPartners: LandlordPartnersService) {}

  @Get(':id/partner-offers')
  async listOffers(@Param('id', new ParseUUIDPipe()) id: string) {
    return ok(await this.landlordPartners.listOffers(id));
  }

  @Get(':id/partner-offers/preview')
  async previewOffer(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() q: PreviewOwnerPartnerOfferQueryDto,
  ) {
    return ok(await this.landlordPartners.previewOffer(id, q));
  }

  @Post(':id/partner-offers/referrals')
  async createReferral(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateOwnerReferralDto,
    @Req() req: Request,
  ) {
    return ok(
      await this.landlordPartners.createReferral(id, dto, {
        ip: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
      }),
    );
  }

  @Post(':id/partner-offers/requests/:requestId/decline')
  @HttpCode(200)
  async declineConsentRequest(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
  ) {
    return ok(await this.landlordPartners.declineConsentRequest(id, requestId));
  }

  @Get(':id/partner-consents')
  async listConsents(@Param('id', new ParseUUIDPipe()) id: string) {
    return ok(await this.landlordPartners.listConsents(id));
  }

  @Post(':id/partner-consents/:consentId/withdraw')
  @HttpCode(200)
  async withdrawConsent(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('consentId', new ParseUUIDPipe()) consentId: string,
  ) {
    return ok(await this.landlordPartners.withdrawConsent(id, consentId));
  }
}

/**
 * Server-to-server Partner API (`/api/partners/v1/*`).
 * Excluded from `/api/v1` global prefix and from the public OpenAPI document.
 */
@ApiExcludeController()
@Public()
@UseGuards(PartnerApiGuard)
@Controller('api/partners/v1')
export class PartnerApiController {
  constructor(private readonly partners: PartnersService) {}

  @Get('referrals/:id')
  async getReferral(@Req() req: PartnerRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return ok(await this.partners.getReferralForPartner(req.financialPartner!, id));
  }

  @Post('referrals/:id/status')
  @HttpCode(200)
  async updateStatus(
    @Req() req: PartnerRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: RecordReferralOutcomeDto,
  ) {
    return ok(await this.partners.updateReferralStatusFromPartner(req.financialPartner!, id, dto));
  }

  @Post('referrals/:id/payment')
  @HttpCode(200)
  async reportPayment(
    @Req() req: PartnerRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReportReferralPaymentDto,
  ) {
    return ok(await this.partners.reportPaymentFromPartner(req.financialPartner!, id, dto));
  }

  @Post('referrals/:id/policy')
  @HttpCode(200)
  async reportPolicy(
    @Req() req: PartnerRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReportReferralPolicyDto,
  ) {
    return ok(await this.partners.reportPolicyFromPartner(req.financialPartner!, id, dto));
  }

  @Post('referrals/:id/policy/cancel')
  @HttpCode(200)
  async cancelPolicy(
    @Req() req: PartnerRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CancelReferralPolicyDto,
  ) {
    return ok(await this.partners.cancelPolicyFromPartner(req.financialPartner!, id, dto));
  }

  @Post('referrals/:id/repayment-plan')
  @HttpCode(200)
  async reportRepaymentPlan(
    @Req() req: PartnerRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReportRepaymentPlanDto,
  ) {
    return ok(await this.partners.reportRepaymentPlanFromPartner(req.financialPartner!, id, dto));
  }

  @Post('referrals/:id/repayment-plan/end')
  @HttpCode(200)
  async endRepaymentPlan(
    @Req() req: PartnerRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: EndRepaymentPlanDto,
  ) {
    return ok(await this.partners.endRepaymentPlanFromPartner(req.financialPartner!, id, dto));
  }
}

function idemKey(raw?: string) {
  const k = raw?.trim();
  if (k && k.length > 100) {
    throw AppError.validation([{ field: 'Idempotency-Key', message: 'At most 100 characters' }]);
  }
  return k || undefined;
}

@ApiTags('Lender payments')
@ApiBearerAuth()
@Controller('lender-payments')
export class LenderPaymentsController {
  constructor(
    private readonly partners: PartnersService,
    private readonly payouts: PayoutsService,
  ) {}

  @Get()
  @RequirePermission('remittances:view')
  async list(@Query() q: ListLenderPaymentsQueryDto) {
    return ok(await this.partners.listLenderPayments(q));
  }

  @Post(':id/pay')
  @HttpCode(200)
  @RequirePermission('remittances:pay')
  async pay(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: PayLenderPaymentDto) {
    return ok(await this.partners.payLenderPayment(id, dto));
  }

  @Post(':id/send')
  @HttpCode(200)
  @RequirePermission('remittances:pay')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async send(@Param('id', new ParseUUIDPipe()) id: string, @Headers('idempotency-key') k?: string) {
    return ok(await this.payouts.sendLenderPayment(id, idemKey(k)));
  }

  @Post(':id/payout/resolve')
  @HttpCode(200)
  @RequirePermission('remittances:pay')
  async resolve(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ResolvePayoutDto) {
    return ok(await this.payouts.resolveLenderPayment(id, dto));
  }
}

@ApiExcludeController()
@Public()
@UseGuards(JobsGuard)
@Controller('internal/jobs')
export class PartnerReferralsJobsController {
  constructor(private readonly job: PartnerReferralsJobService) {}

  @Post('partner-referrals')
  @HttpCode(200)
  async runDue() {
    return ok(await this.job.runDue());
  }
}
