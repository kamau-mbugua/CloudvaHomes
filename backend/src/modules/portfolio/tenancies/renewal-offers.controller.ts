import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { ok } from '../../../common/http/response.js';
import { Public, RequirePermission } from '../../auth/decorators.js';
import { JobsGuard } from '../../jobs/job-auth.js';
import {
  AcceptRenewalOfferDto,
  CreateRenewalOfferDto,
  DeclineRenewalOfferDto,
  RenewalRemindersJobDto,
  TalkRenewalOfferDto,
} from './renewal-offers.dto.js';
import { RenewalOffersService } from './renewal-offers.service.js';

@ApiTags('Renewal offers (staff)')
@ApiBearerAuth()
@Controller('tenancies/:id/renewal-offers')
export class StaffRenewalOffersController {
  constructor(private readonly offers: RenewalOffersService) {}

  @Post()
  @RequirePermission('tenancies:update')
  async create(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateRenewalOfferDto) {
    return ok(await this.offers.create(id, dto));
  }

  @Get()
  @RequirePermission('tenancies:view')
  async list(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.offers.listForTenancy(id));
  }

  @Post(':oid/withdraw')
  @HttpCode(200)
  @RequirePermission('tenancies:update')
  async withdraw(@Param('id', ParseUUIDPipe) id: string, @Param('oid', ParseUUIDPipe) oid: string) {
    return ok(await this.offers.withdraw(id, oid));
  }
}

@ApiTags('Public renewal offers')
@Public()
@Controller('public/renewal-offers')
export class PublicRenewalOffersController {
  constructor(private readonly offers: RenewalOffersService) {}

  @Get(':token')
  async get(@Param('token') token: string) {
    return ok(await this.offers.getPublic(token));
  }

  @Post(':token/code')
  @HttpCode(200)
  async code(@Param('token') token: string) {
    return ok(await this.offers.sendPublicCode(token));
  }

  @Post(':token/accept')
  @HttpCode(200)
  async accept(@Param('token') token: string, @Body() dto: AcceptRenewalOfferDto) {
    return ok(await this.offers.acceptPublic(token, dto));
  }

  @Post(':token/decline')
  @HttpCode(200)
  async decline(@Param('token') token: string, @Body() dto: DeclineRenewalOfferDto) {
    return ok(await this.offers.declinePublic(token, dto));
  }

  @Post(':token/talk')
  @HttpCode(200)
  async talk(@Param('token') token: string, @Body() dto: TalkRenewalOfferDto) {
    return ok(await this.offers.talkPublic(token, dto));
  }
}

@ApiExcludeController()
@Public()
@UseGuards(JobsGuard)
@Controller('internal/jobs')
export class RenewalJobsController {
  constructor(private readonly offers: RenewalOffersService) {}

  /** Daily 09:05 Nairobi: expires overdue renewal offers and sends 30- and 14-day reminders. */
  @Post('renewal-reminders')
  @HttpCode(200)
  async run(@Body() dto: RenewalRemindersJobDto) {
    return ok(await this.offers.runRemindersAndExpiry(dto.now ? new Date(dto.now) : undefined));
  }
}
