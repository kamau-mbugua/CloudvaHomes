import {
  AgreeDepositSettlementDto,
  DisputeDepositSettlementDto,
} from '../payments/deposit-settlement/deposit-settlement.dto.js';
import { inspectionKind } from '../portfolio/inspections/inspections.controller.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiExcludeEndpoint,
  ApiHeader,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AppError } from '../../common/errors/app-error.js';
import { PaginationQueryDto } from '../../common/http/pagination.js';
import { ok } from '../../common/http/response.js';
import { Public, RequirePermission } from '../auth/decorators.js';
import { renderInvoicePdf } from '../billing/invoices/invoice-pdf.js';
import { sendFile } from '../files/uploads.controller.js';
import { MAX_UPLOAD_BYTES } from '../files/uploads.service.js';
import { renderOwnerFundStatementPdf } from '../funds/owner-fund-statement-pdf.js';
import { CreateVisitorPassDto } from '../gate/gate.dto.js';
import { JobsGuard } from '../jobs/job-auth.js';
import {
  CreateTenantMaintenanceRequestDto,
  RateMaintenanceRequestDto,
} from '../maintenance/maintenance.dto.js';
import { StatementQueryDto } from '../payments/payments.dto.js';
import { renderReceiptPdf, renderStatementPdf, renderUnitStatementPdf } from '../payments/pdfs.js';
import { renderPaymentCertificatePdf } from './payment-certificate-pdf.js';
import { PaymentCertificatesService } from './payment-certificates.service.js';
import { currentContext } from '../../common/context/request-context.js';
import { renderLeasePdf } from '../portfolio/tenancies/lease-pdf.js';
import { MessagesService } from './messages.service.js';
import { TenantAccountsService } from './tenant-accounts.service.js';
import { BroadcastsService } from './broadcasts.service.js';
import {
  BulkPortalDto,
  ListMessagesQueryDto,
  RunRemindersDto,
  TenantActivityQueryDto,
  TenantInvoicesQueryDto,
  TenantMonthlyQueryDto,
  CertificateQueryDto,
  TenantNoticeDto,
  TenantNoticePreviewDto,
  TenantPayDto,
} from './tenant-portal.dto.js';
import { TenantPortalService } from './tenant-portal.service.js';

function pdf(res: Response, filename: string, data: Buffer) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  return new StreamableFile(data);
}

function key(raw?: string) {
  const k = raw?.trim();
  if (k && k.length > 100)
    throw AppError.validation([{ field: 'Idempotency-Key', message: 'At most 100 characters' }]);
  return k || undefined;
}

@ApiTags('Tenant portal (staff)')
@ApiBearerAuth()
@Controller()
export class TenantAccessController {
  constructor(
    private readonly accounts: TenantAccountsService,
    private readonly messages: MessagesService,
  ) {}

  /** All current tenants (optionally of one property) without access yet. */
  @Post('tenants/portal-access')
  @HttpCode(200)
  @RequirePermission('tenants:update')
  async grantAll(@Body() dto: BulkPortalDto) {
    return ok(await this.accounts.grantAll(dto.propertyId));
  }

  @Post('tenants/:id/portal-access')
  @HttpCode(200)
  @RequirePermission('tenants:update')
  async grant(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.accounts.grant(id));
  }

  @Delete('tenants/:id/portal-access')
  @RequirePermission('tenants:update')
  async revoke(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.accounts.revoke(id));
  }

  /** Texts the tenant their current balance and how to pay. */
  @Post('tenants/:id/reminder')
  @HttpCode(200)
  @RequirePermission('tenants:update')
  async remind(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.accounts.remindNow(id));
  }

  /** Runs today's automatic due-soon and overdue reminders for the active organisation. */
  @Post('tenants/run-reminders')
  @HttpCode(200)
  @RequirePermission('tenants:update')
  async runReminders(@Body() dto: RunRemindersDto) {
    return ok(await this.accounts.runReminders(undefined, { dryRun: dto.dryRun }));
  }

  @Get('messages')
  @RequirePermission('tenants:view')
  list(@Query() q: ListMessagesQueryDto) {
    return this.messages.list(q);
  }
}

/** The tenant's own account: any signed-in user, limited to the tenants linked to them. */
@ApiTags('Tenant portal')
@ApiBearerAuth()
@Controller('tenant/accounts')
export class TenantPortalController {
  constructor(private readonly portal: TenantPortalService) {}

  @Get()
  async mine() {
    return ok(await this.portal.mine());
  }

  @Get('overview')
  async consolidatedOverview() {
    return ok(await this.portal.consolidatedOverview());
  }

  /** Billed vs paid per month across my homes (or one). Declared before `:id`. */
  @Get('overview/monthly')
  async monthly(@Query() q: TenantMonthlyQueryDto) {
    return ok(await this.portal.monthly(q));
  }

  /** Latest payments, invoices, rent changes and notices across my homes (or one). */
  @Get('overview/activity')
  async activity(@Query() q: TenantActivityQueryDto) {
    return ok(await this.portal.activity(q));
  }

  @Get(':id')
  async overview(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.portal.overview(id));
  }

  @Get(':id/invoices')
  invoices(@Param('id', ParseUUIDPipe) id: string, @Query() q: TenantInvoicesQueryDto) {
    return this.portal.invoicesList(id, q);
  }

  @Get(':id/invoices/:invoiceId')
  async invoice(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
  ) {
    return ok(await this.portal.invoice(id, invoiceId));
  }

  @Get(':id/invoices/:invoiceId/pdf')
  @ApiProduces('application/pdf')
  async invoicePdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.portal.invoicePdf(id, invoiceId);
    return pdf(res, `${data.invoice.number}.pdf`, await renderInvoicePdf(data));
  }

  @Get(':id/statement')
  async statement(@Param('id', ParseUUIDPipe) id: string, @Query() q: StatementQueryDto) {
    return ok(await this.portal.statement(id, q));
  }

  @Get(':id/statement/pdf')
  @ApiProduces('application/pdf')
  async statementPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: StatementQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.portal.statementPdf(id, q);
    return pdf(res, `statement-${data.statement.tenant.code}.pdf`, await renderStatementPdf(data));
  }

  @Get(':id/payments')
  payments(@Param('id', ParseUUIDPipe) id: string, @Query() q: PaginationQueryDto) {
    return this.portal.paymentsList(id, q);
  }

  @Get(':id/payments/:paymentId/receipt')
  @ApiProduces('application/pdf')
  async receipt(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.portal.receipt(id, paymentId);
    return pdf(res, `${data.payment.number}.pdf`, await renderReceiptPdf(data));
  }

  /** Sends an M-Pesa prompt to the tenant's phone. Poll GET …/pay/:stkId. */
  @Post(':id/pay')
  @HttpCode(202)
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async pay(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TenantPayDto,
    @Headers('idempotency-key') k?: string,
  ) {
    return ok(await this.portal.pay(id, dto, key(k)));
  }

  @Get(':id/pay/:stkId')
  async payStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('stkId', ParseUUIDPipe) stkId: string,
  ) {
    return ok(await this.portal.payStatus(id, stkId));
  }

  @Get(':id/requests')
  requests(@Param('id', ParseUUIDPipe) id: string, @Query() q: PaginationQueryDto) {
    return this.portal.requestsList(id, q);
  }

  @Post(':id/requests')
  async createRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateTenantMaintenanceRequestDto,
  ) {
    return ok(await this.portal.createRequest(id, dto));
  }

  @Post(':id/requests/:requestId/rating')
  @HttpCode(200)
  async rateRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: RateMaintenanceRequestDto,
  ) {
    return ok(await this.portal.rateRequest(id, requestId, dto));
  }

  @Post(':id/uploads')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  async uploadPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile()
    file?: { buffer: Buffer; size: number },
  ) {
    return ok(await this.portal.uploadMaintenancePhoto(id, file));
  }

  @Get(':id/requests/:requestId/photos/:uploadId')
  async requestPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.portal.requestPhoto(id, requestId, uploadId);
    return sendFile(res, upload, data);
  }

  /** Move-in / move-out inspections of the tenant's own tenancy (phase 13). */
  @Get(':id/tenancies/:tenancyId/inspections')
  async inspections(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
  ) {
    return ok(await this.portal.inspections(id, tenancyId));
  }

  @Post(':id/tenancies/:tenancyId/inspections/:kind/acknowledge')
  @HttpCode(200)
  async acknowledgeInspection(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Param('kind') kind: string,
  ) {
    return ok(await this.portal.acknowledgeInspection(id, tenancyId, inspectionKind(kind)));
  }

  /** Phase 14: the deposit statement after move-out, and the tenant's answer. */
  @Get(':id/tenancies/:tenancyId/deposit-settlement')
  async depositSettlement(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
  ) {
    return ok(await this.portal.depositSettlement(id, tenancyId));
  }

  @Post(':id/tenancies/:tenancyId/deposit-settlement/agree')
  @HttpCode(200)
  async agreeDepositSettlement(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Body() dto: AgreeDepositSettlementDto,
  ) {
    return ok(
      await this.portal.respondToDepositSettlement(id, tenancyId, { kind: 'agree' }, dto.sentAt),
    );
  }

  @Post(':id/tenancies/:tenancyId/deposit-settlement/dispute')
  @HttpCode(200)
  async disputeDepositSettlement(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Body() dto: DisputeDepositSettlementDto,
  ) {
    return ok(
      await this.portal.respondToDepositSettlement(
        id,
        tenancyId,
        { kind: 'dispute', reason: dto.reason },
        dto.sentAt,
      ),
    );
  }

  @Get(':id/tenancies/:tenancyId/deposit-settlement/pdf')
  @ApiProduces('application/pdf')
  async depositSettlementPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { buffer, filename } = await this.portal.depositSettlementPdf(id, tenancyId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(buffer);
  }

  /** Phase 23: a payment history certificate PDF (last `months`, default 12). */
  @Get(':id/payment-certificate/pdf')
  @ApiProduces('application/pdf')
  async paymentCertificate(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: CertificateQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cert = await this.portal.paymentCertificate(id, q.months ?? 12);
    return pdf(
      res,
      `payment-history-${cert.summary.tenantCode}.pdf`,
      await renderPaymentCertificatePdf(cert),
    );
  }

  /** Notice to vacate (phase 14): what a move-out date means, then giving notice. */
  @Get(':id/tenancies/:tenancyId/notice')
  async noticePreview(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Query() q: TenantNoticePreviewDto,
  ) {
    return ok(await this.portal.noticePreview(id, tenancyId, q.moveOutDate));
  }

  @Post(':id/tenancies/:tenancyId/notice')
  @HttpCode(200)
  async giveNotice(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Body() dto: TenantNoticeDto,
  ) {
    return ok(await this.portal.giveNotice(id, tenancyId, dto));
  }

  @Get(':id/tenancies/:tenancyId/inspections/:kind/photos/:uploadId')
  async inspectionPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Param('kind') kind: string,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.portal.inspectionPhoto(
      id,
      tenancyId,
      inspectionKind(kind),
      uploadId,
    );
    return sendFile(res, upload, data);
  }

  @Get(':id/tenancies/:tenancyId/inspections/:kind/pdf')
  @ApiProduces('application/pdf')
  async inspectionPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Param('kind') kind: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const k = inspectionKind(kind);
    return pdf(
      res,
      `${k === 'MOVE_IN' ? 'Move-in' : 'Move-out'}-inspection.pdf`,
      await this.portal.inspectionPdf(id, tenancyId, k),
    );
  }

  @Get(':id/tenancies/:tenancyId/lease/pdf')
  @ApiProduces('application/pdf')
  async leasePdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.portal.leasePdf(id, tenancyId);
    const filename = `Lease-${data.tenancy.unit.property.code}-${data.tenancy.unit.number}.pdf`;
    return pdf(res, filename, await renderLeasePdf(data));
  }

  @Get(':id/tenancies/:tenancyId/lease-document')
  async leaseDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.portal.leaseDocument(id, tenancyId);
    return sendFile(res, upload, data);
  }

  @Get(':id/tenancies/:tenancyId/statement')
  async unitStatement(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Query() q: StatementQueryDto,
  ) {
    return ok(await this.portal.unitStatement(id, tenancyId, q));
  }

  @Get(':id/tenancies/:tenancyId/statement/pdf')
  @ApiProduces('application/pdf')
  async unitStatementPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Query() q: StatementQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.portal.unitStatementPdf(id, tenancyId, q);
    const filename = `unit-statement-${data.statement.property.code}-${data.statement.unit.number}.pdf`;
    return pdf(res, filename, await renderUnitStatementPdf(data));
  }

  @Get(':id/funds')
  async funds(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.portal.fundsList(id));
  }

  @Get(':id/funds/:fundId/statement')
  async fundStatement(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fundId', ParseUUIDPipe) fundId: string,
    @Query() q: StatementQueryDto,
  ) {
    return ok(await this.portal.fundStatement(id, fundId, q));
  }

  @Get(':id/funds/:fundId/statement/pdf')
  @ApiProduces('application/pdf')
  async fundStatementPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fundId', ParseUUIDPipe) fundId: string,
    @Query() q: StatementQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.portal.fundStatementPdf(id, fundId, q);
    const filename = `fund-statement-${data.statement.property.code}-${data.statement.fund.name.replace(/[^A-Za-z0-9_-]+/g, '-')}.pdf`;
    return pdf(res, filename, await renderOwnerFundStatementPdf(data));
  }

  @Get(':id/documents')
  async estateDocuments(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.portal.estateDocuments(id));
  }

  @Get(':id/documents/:documentId/file')
  async estateDocumentFile(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.portal.estateDocumentFile(id, documentId);
    return sendFile(res, upload, data);
  }

  @Get(':id/visitor-passes')
  visitorPasses(@Param('id', ParseUUIDPipe) id: string, @Query() q: PaginationQueryDto) {
    return this.portal.visitorPassesList(id, q);
  }

  @Post(':id/visitor-passes')
  async createVisitorPass(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateVisitorPassDto,
  ) {
    return ok(await this.portal.createVisitorPass(id, dto));
  }

  @Post(':id/visitor-passes/:passId/cancel')
  @HttpCode(200)
  async cancelVisitorPass(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('passId', ParseUUIDPipe) passId: string,
  ) {
    return ok(await this.portal.cancelVisitorPass(id, passId));
  }

  @Post(':id/visitor-passes/:passId/resend')
  @HttpCode(200)
  async resendVisitorPass(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('passId', ParseUUIDPipe) passId: string,
  ) {
    return ok(await this.portal.resendVisitorPass(id, passId));
  }

  @Get(':id/walk-ins')
  walkIns(@Param('id', ParseUUIDPipe) id: string, @Query() q: PaginationQueryDto) {
    return this.portal.walkInsList(id, q);
  }

  @Post(':id/walk-ins/:walkInId/approve')
  @HttpCode(200)
  async approveWalkIn(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('walkInId', ParseUUIDPipe) walkInId: string,
  ) {
    return ok(await this.portal.approveWalkIn(id, walkInId));
  }

  @Post(':id/walk-ins/:walkInId/reject')
  @HttpCode(200)
  async rejectWalkIn(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('walkInId', ParseUUIDPipe) walkInId: string,
  ) {
    return ok(await this.portal.rejectWalkIn(id, walkInId));
  }

  @Get(':id/walk-ins/:walkInId/photo')
  async walkInPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('walkInId', ParseUUIDPipe) walkInId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.portal.walkInPhoto(id, walkInId);
    return sendFile(res, upload, data);
  }

  @Get(':id/signature-requests')
  async signatureRequests(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.portal.openSignatureRequests(id));
  }

  @Get(':id/renewal-offers')
  async renewalOffers(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.portal.openRenewalOffers(id));
  }

  @Get(':id/tenancies/:tenancyId/addenda')
  async addenda(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
  ) {
    return ok(await this.portal.completedAddenda(id, tenancyId));
  }

  @Get(':id/tenancies/:tenancyId/addenda/:addendumId/pdf')
  @ApiProduces('application/pdf')
  async addendumPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tenancyId', ParseUUIDPipe) tenancyId: string,
    @Param('addendumId', ParseUUIDPipe) addendumId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.portal.completedAddendumPdf(id, tenancyId, addendumId);
    return sendFile(res, upload, data);
  }
}

/** Anyone holding a certificate's code can check it (phase 23). */
@ApiTags('Public')
@Public()
@Controller('public/certificates')
export class PublicCertificatesController {
  constructor(private readonly certificates: PaymentCertificatesService) {}

  @Get(':code')
  async verify(@Param('code') code: string) {
    return ok(await this.certificates.verify(code, currentContext()?.ip ?? 'unknown'));
  }
}

/** Cloud Scheduler, daily 09:00 Nairobi. */
@Public()
@UseGuards(JobsGuard)
@Controller('internal/jobs')
export class ReminderJobsController {
  constructor(
    private readonly accounts: TenantAccountsService,
    private readonly broadcasts: BroadcastsService,
  ) {}

  /** Every minute: finish broadcasts a restart interrupted. */
  @Post('broadcast-sweep')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async broadcastSweep() {
    return { data: await this.broadcasts.sweep() };
  }

  @Post('reminders')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async reminders() {
    return { data: await this.accounts.runRemindersAll() };
  }

  @Post('rent-reminders')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async rentReminders() {
    return { data: await this.accounts.runRemindersAll() };
  }
}
