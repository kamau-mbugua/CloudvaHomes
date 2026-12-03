import { applyDecorators, Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { PublicApi, RequirePermission } from '../auth/decorators.js';
import {
  PublicBookingDetailResponseDto,
  PublicBookingListResponseDto,
  PublicErrorEnvelopeDto,
  PublicInvoiceDetailResponseDto,
  PublicInvoiceListResponseDto,
  PublicInvoicesQueryDto,
  PublicMaintenanceQueryDto,
  PublicMaintenanceRequestDetailResponseDto,
  PublicMaintenanceRequestListResponseDto,
  PublicPaymentDetailResponseDto,
  PublicPaymentListResponseDto,
  PublicPaymentsQueryDto,
  PublicPropertyDetailResponseDto,
  PublicPropertyListResponseDto,
  PublicTenanciesQueryDto,
  PublicTenancyDetailResponseDto,
  PublicTenancyListResponseDto,
  PublicTenantDetailResponseDto,
  PublicTenantListResponseDto,
  PublicUnitDetailResponseDto,
  PublicUnitListResponseDto,
  PublicUnitsQueryDto,
  PublicUpdatedListQueryDto,
  PublicVacancyDetailResponseDto,
  PublicVacancyListResponseDto,
} from './public-api.dto.js';
import { PublicApiService } from './public-api.service.js';

export const PUBLIC_API_SECURITY = 'api-key';

const PublicApiErrors = () =>
  applyDecorators(
    ApiUnauthorizedResponse({
      description: 'Missing, invalid, revoked, or inactive KodiHQ API key (`API_KEY_*`).',
      type: PublicErrorEnvelopeDto,
    }),
    ApiForbiddenResponse({
      description: 'The API key does not hold the required scope for this endpoint (`FORBIDDEN`).',
      type: PublicErrorEnvelopeDto,
    }),
    ApiNotFoundResponse({
      description: 'Resource not found in this organisation (`NOT_FOUND`).',
      type: PublicErrorEnvelopeDto,
    }),
    ApiUnprocessableEntityResponse({
      description: 'Invalid query parameter, UUID, or cursor (`VALIDATION_ERROR`).',
      type: PublicErrorEnvelopeDto,
    }),
    ApiTooManyRequestsResponse({
      description:
        'Rate limit exceeded (120 requests/minute per key or 30 failed attempts/minute per IP; `RATE_LIMITED` with `Retry-After`).',
      type: PublicErrorEnvelopeDto,
    }),
  );

@PublicApi()
@ApiBearerAuth(PUBLIC_API_SECURITY)
@Controller('api/public/v1')
export class PublicApiController {
  constructor(private readonly publicApi: PublicApiService) {}

  // ── Properties ──

  @ApiTags('Properties')
  @ApiOperation({ summary: 'List properties (`properties:view`)' })
  @ApiOkResponse({ type: PublicPropertyListResponseDto })
  @PublicApiErrors()
  @RequirePermission('properties:view')
  @Get('properties')
  async listProperties(@Query() query: PublicUpdatedListQueryDto) {
    return this.publicApi.listProperties(query);
  }

  @ApiTags('Properties')
  @ApiOperation({ summary: 'Get a property by ID (`properties:view`)' })
  @ApiOkResponse({ type: PublicPropertyDetailResponseDto })
  @PublicApiErrors()
  @RequirePermission('properties:view')
  @Get('properties/:id')
  async getProperty(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.publicApi.getProperty(id));
  }

  // ── Units ──

  @ApiTags('Units')
  @ApiOperation({ summary: 'List units (`units:view`)' })
  @ApiOkResponse({ type: PublicUnitListResponseDto })
  @PublicApiErrors()
  @RequirePermission('units:view')
  @Get('units')
  async listUnits(@Query() query: PublicUnitsQueryDto) {
    return this.publicApi.listUnits(query);
  }

  @ApiTags('Units')
  @ApiOperation({ summary: 'Get a unit by ID (`units:view`)' })
  @ApiOkResponse({ type: PublicUnitDetailResponseDto })
  @PublicApiErrors()
  @RequirePermission('units:view')
  @Get('units/:id')
  async getUnit(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.publicApi.getUnit(id));
  }

  // ── Tenants ──

  @ApiTags('Tenants')
  @ApiOperation({ summary: 'List tenants (`tenants:view`)' })
  @ApiOkResponse({ type: PublicTenantListResponseDto })
  @PublicApiErrors()
  @RequirePermission('tenants:view')
  @Get('tenants')
  async listTenants(@Query() query: PublicUpdatedListQueryDto) {
    return this.publicApi.listTenants(query);
  }

  @ApiTags('Tenants')
  @ApiOperation({ summary: 'Get a tenant by ID (`tenants:view`)' })
  @ApiOkResponse({ type: PublicTenantDetailResponseDto })
  @PublicApiErrors()
  @RequirePermission('tenants:view')
  @Get('tenants/:id')
  async getTenant(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.publicApi.getTenant(id));
  }

  // ── Tenancies ──

  @ApiTags('Tenancies')
  @ApiOperation({ summary: 'List tenancies (`tenancies:view`)' })
  @ApiOkResponse({ type: PublicTenancyListResponseDto })
  @PublicApiErrors()
  @RequirePermission('tenancies:view')
  @Get('tenancies')
  async listTenancies(@Query() query: PublicTenanciesQueryDto) {
    return this.publicApi.listTenancies(query);
  }

  @ApiTags('Tenancies')
  @ApiOperation({ summary: 'Get a tenancy by ID (`tenancies:view`)' })
  @ApiOkResponse({ type: PublicTenancyDetailResponseDto })
  @PublicApiErrors()
  @RequirePermission('tenancies:view')
  @Get('tenancies/:id')
  async getTenancy(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.publicApi.getTenancy(id));
  }

  // ── Invoices ──

  @ApiTags('Invoices')
  @ApiOperation({ summary: 'List invoices (`invoices:view`)' })
  @ApiOkResponse({ type: PublicInvoiceListResponseDto })
  @PublicApiErrors()
  @RequirePermission('invoices:view')
  @Get('invoices')
  async listInvoices(@Query() query: PublicInvoicesQueryDto) {
    return this.publicApi.listInvoices(query);
  }

  @ApiTags('Invoices')
  @ApiOperation({ summary: 'Get an invoice by ID (`invoices:view`)' })
  @ApiOkResponse({ type: PublicInvoiceDetailResponseDto })
  @PublicApiErrors()
  @RequirePermission('invoices:view')
  @Get('invoices/:id')
  async getInvoice(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.publicApi.getInvoice(id));
  }

  // ── Payments ──

  @ApiTags('Payments')
  @ApiOperation({ summary: 'List payments (`payments:view`)' })
  @ApiOkResponse({ type: PublicPaymentListResponseDto })
  @PublicApiErrors()
  @RequirePermission('payments:view')
  @Get('payments')
  async listPayments(@Query() query: PublicPaymentsQueryDto) {
    return this.publicApi.listPayments(query);
  }

  @ApiTags('Payments')
  @ApiOperation({ summary: 'Get a payment by ID (`payments:view`)' })
  @ApiOkResponse({ type: PublicPaymentDetailResponseDto })
  @PublicApiErrors()
  @RequirePermission('payments:view')
  @Get('payments/:id')
  async getPayment(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.publicApi.getPayment(id));
  }

  // ── Vacancies ──

  @ApiTags('Vacancies')
  @ApiOperation({ summary: 'List vacancies (`vacancies:view`)' })
  @ApiOkResponse({ type: PublicVacancyListResponseDto })
  @PublicApiErrors()
  @RequirePermission('vacancies:view')
  @Get('vacancies')
  async listVacancies(@Query() query: PublicUpdatedListQueryDto) {
    return this.publicApi.listVacancies(query);
  }

  @ApiTags('Vacancies')
  @ApiOperation({ summary: 'Get a vacancy by ID (`vacancies:view`)' })
  @ApiOkResponse({ type: PublicVacancyDetailResponseDto })
  @PublicApiErrors()
  @RequirePermission('vacancies:view')
  @Get('vacancies/:id')
  async getVacancy(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.publicApi.getVacancy(id));
  }

  // ── Bookings ──

  @ApiTags('Bookings')
  @ApiOperation({ summary: 'List short-stay bookings (`bookings:view`)' })
  @ApiOkResponse({ type: PublicBookingListResponseDto })
  @PublicApiErrors()
  @RequirePermission('bookings:view')
  @Get('bookings')
  async listBookings(@Query() query: PublicUpdatedListQueryDto) {
    return this.publicApi.listBookings(query);
  }

  @ApiTags('Bookings')
  @ApiOperation({ summary: 'Get a short-stay booking by ID (`bookings:view`)' })
  @ApiOkResponse({ type: PublicBookingDetailResponseDto })
  @PublicApiErrors()
  @RequirePermission('bookings:view')
  @Get('bookings/:id')
  async getBooking(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.publicApi.getBooking(id));
  }

  // ── Maintenance requests ──

  @ApiTags('Maintenance Requests')
  @ApiOperation({ summary: 'List maintenance requests (`maintenance:view`)' })
  @ApiOkResponse({ type: PublicMaintenanceRequestListResponseDto })
  @PublicApiErrors()
  @RequirePermission('maintenance:view')
  @Get('maintenance-requests')
  async listMaintenanceRequests(@Query() query: PublicMaintenanceQueryDto) {
    return this.publicApi.listMaintenanceRequests(query);
  }

  @ApiTags('Maintenance Requests')
  @ApiOperation({ summary: 'Get a maintenance request by ID (`maintenance:view`)' })
  @ApiOkResponse({ type: PublicMaintenanceRequestDetailResponseDto })
  @PublicApiErrors()
  @RequirePermission('maintenance:view')
  @Get('maintenance-requests/:id')
  async getMaintenanceRequest(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.publicApi.getMaintenanceRequest(id));
  }
}
