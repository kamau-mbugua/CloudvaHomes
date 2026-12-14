import {
  Body,
  Controller,
  Inject,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ok } from '../../../common/http/response.js';
import { ENV } from '../../../config/config.module.js';
import type { Env } from '../../../config/env.js';
import { ApplicantsService } from '../../applicants/applicants.service.js';
import { PublicJoinWaitlistDto } from '../../applicants/waitlist.dto.js';
import { WaitlistService } from '../../applicants/waitlist.service.js';
import { Public } from '../../auth/decorators.js';
import { sendShortLink } from '../../notifications/short-links.controller.js';
import { isShortLinkHost, ShortLinksService } from '../../notifications/short-links.service.js';
import { MAX_PHOTO_UPLOAD_BYTES, UploadsService } from '../../files/uploads.service.js';
import {
  PublicAvailabilityQueryDto,
  PublicAvailableUnitsQueryDto,
  PublicBookingCancelDto,
  PublicBookingPayDto,
  PublicCreateBookingDto,
  PublicCreateEnquiryDto,
  PublicQuoteDto,
  PublicRentQueryDto,
  PublicSaveRegistrationDto,
  PublicVerifyPhoneDto,
} from './public-site.dto.js';
import { photoWidth } from '../../files/photo-variants.js';
import { PublicSiteService } from './public-site.service.js';
import { SubmitReviewDto } from '../reviews/reviews.dto.js';
import { siteCsp } from './site-html.js';

function clientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || '0.0.0.0';
}

@ApiTags('Public Stays Site')
@Public()
@Controller('public')
export class PublicSiteController {
  constructor(
    private readonly publicSite: PublicSiteService,
    private readonly applicants: ApplicantsService,
    private readonly waitlist: WaitlistService,
    private readonly uploads: UploadsService,
    private readonly shortLinks: ShortLinksService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get('sites/:slug')
  async getSite(@Param('slug') slug: string) {
    return ok(await this.publicSite.getSite(slug));
  }

  @Get('sites/:slug/rent')
  async listRent(@Param('slug') slug: string, @Query() q: PublicRentQueryDto, @Req() req: Request) {
    return ok(await this.publicSite.listRent(slug, q, clientIp(req)));
  }

  @Get('sites/:slug/rent/:id')
  async getRent(
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return ok(await this.publicSite.getRent(slug, id, clientIp(req)));
  }

  @Get('sites/:slug/rent/:id/viewing-times')
  async getRentViewingTimes(
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return ok(await this.applicants.getPublicViewingTimes(slug, id, clientIp(req)));
  }

  @Post('sites/:slug/rent/:id/verify')
  @HttpCode(202)
  async verifyRentEnquiryPhone(
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PublicVerifyPhoneDto,
    @Req() req: Request,
  ) {
    return ok(await this.applicants.verifyPublicEnquiryPhone(slug, id, dto.phone, clientIp(req)));
  }

  @Post('sites/:slug/rent/:id/enquiries')
  @HttpCode(200)
  async submitRentEnquiry(
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PublicCreateEnquiryDto,
    @Req() req: Request,
  ) {
    return ok(await this.applicants.submitPublicEnquiry(slug, id, dto, clientIp(req)));
  }

  @Post('sites/:slug/waitlist/verify')
  @HttpCode(202)
  async verifyWaitlistPhone(
    @Param('slug') slug: string,
    @Body() dto: PublicVerifyPhoneDto,
    @Req() req: Request,
  ) {
    return ok(await this.waitlist.verifyPublicPhone(slug, dto.phone, clientIp(req)));
  }

  @Post('sites/:slug/waitlist')
  @HttpCode(200)
  async joinWaitlist(
    @Param('slug') slug: string,
    @Body() dto: PublicJoinWaitlistDto,
    @Req() req: Request,
  ) {
    return ok(await this.waitlist.joinPublic(slug, dto, clientIp(req)));
  }

  @Post('waitlist/:token/stop')
  @HttpCode(200)
  async stopWaitlist(@Param('token') token: string, @Req() req: Request) {
    return ok(await this.waitlist.stopByToken(token, clientIp(req)));
  }

  @Get('sites/:slug/listings/:id')
  async getListing(@Param('slug') slug: string, @Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.publicSite.getListing(slug, id));
  }

  @Get('sites/:slug/listings/:id/availability')
  async getAvailability(
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: PublicAvailabilityQueryDto,
    @Req() req: Request,
  ) {
    return ok(await this.publicSite.getAvailability(slug, id, q, clientIp(req)));
  }

  @Get('sites/:slug/available')
  async getAvailable(
    @Param('slug') slug: string,
    @Query() q: PublicAvailableUnitsQueryDto,
    @Req() req: Request,
  ) {
    return ok(await this.publicSite.getAvailableListings(slug, q, clientIp(req)));
  }

  @Get('sites/:slug/legal/:doc')
  async getLegalPage(@Param('slug') slug: string, @Param('doc') doc: string, @Req() req: Request) {
    return ok(await this.publicSite.getLegalPage(slug, doc, clientIp(req)));
  }

  @Post('sites/:slug/listings/:id/quote')
  @HttpCode(200)
  async quote(
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PublicQuoteDto,
    @Req() req: Request,
  ) {
    return ok(await this.publicSite.quote(slug, id, dto, clientIp(req)));
  }

  @Post('sites/:slug/verify')
  @HttpCode(202)
  async verify(
    @Param('slug') slug: string,
    @Body() dto: PublicVerifyPhoneDto,
    @Req() req: Request,
  ) {
    return ok(await this.publicSite.verifyPhone(slug, dto, clientIp(req)));
  }

  @Post('sites/:slug/bookings')
  async createBooking(
    @Param('slug') slug: string,
    @Body() dto: PublicCreateBookingDto,
    @Req() req: Request,
  ) {
    return ok(await this.publicSite.createBooking(slug, dto, clientIp(req)));
  }

  @Get('bookings/:token')
  async getBooking(@Param('token') token: string, @Req() req: Request) {
    return ok(await this.publicSite.getBookingByToken(token, clientIp(req)));
  }

  @Put('bookings/:token/registration')
  @HttpCode(200)
  async saveRegistration(
    @Param('token') token: string,
    @Body() dto: PublicSaveRegistrationDto,
    @Req() req: Request,
  ) {
    return ok(await this.publicSite.saveRegistrationByToken(token, dto, clientIp(req)));
  }

  @Post('bookings/:token/registration/photos')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_PHOTO_UPLOAD_BYTES, files: 1 } }),
  )
  async uploadRegistrationPhoto(
    @Param('token') token: string,
    @UploadedFile() file: { buffer: Buffer; size: number } | undefined,
    @Req() req: Request,
  ) {
    return ok(await this.publicSite.uploadRegistrationPhotoByToken(token, file, clientIp(req)));
  }

  @Post('bookings/:token/pay')
  @HttpCode(200)
  async payBooking(
    @Param('token') token: string,
    @Body() dto: PublicBookingPayDto,
    @Req() req: Request,
  ) {
    return ok(await this.publicSite.payBookingByToken(token, dto, clientIp(req)));
  }

  @Post('bookings/:token/cancel/verify')
  @HttpCode(202)
  async verifyCancel(@Param('token') token: string, @Req() req: Request) {
    return ok(await this.publicSite.requestCancelCode(token, clientIp(req)));
  }

  @Post('bookings/:token/cancel')
  @HttpCode(200)
  async cancelBooking(
    @Param('token') token: string,
    @Body() dto: PublicBookingCancelDto,
    @Req() req: Request,
  ) {
    return ok(await this.publicSite.cancelBookingByToken(token, dto, clientIp(req)));
  }

  @Post('bookings/:token/check-in')
  @HttpCode(200)
  async selfCheckIn(@Param('token') token: string, @Req() req: Request) {
    return ok(await this.publicSite.selfCheckInByToken(token, clientIp(req)));
  }

  @Post('bookings/:token/check-out')
  @HttpCode(200)
  async selfCheckOut(@Param('token') token: string, @Req() req: Request) {
    return ok(await this.publicSite.selfCheckOutByToken(token, clientIp(req)));
  }

  @Post('bookings/:token/review')
  @HttpCode(201)
  async submitReview(
    @Param('token') token: string,
    @Body() dto: SubmitReviewDto,
    @Req() req: Request,
  ) {
    return ok(await this.publicSite.submitReviewByToken(token, dto, clientIp(req)));
  }

  /** A listing's calendar as iCal (phase 20): dates only, behind its secret token. */
  @Get('ical/:listingId/:file')
  async ical(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Param('file') file: string,
    @Query('skip') skip: string | undefined,
    @Res() res: Response,
  ) {
    const token = file.endsWith('.ics') ? file.slice(0, -4) : '';
    const ics = await this.publicSite.icalFeed(listingId, token, skip);
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.status(200).send(ics);
  }

  @Get('site-html')
  async getSiteHtml(
    @Query('host') host: string | undefined,
    @Query('path') path: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // go.kodihq.co.ke/<code>: an SMS short link, not a booking site.
    if (isShortLinkHost(host ?? '', this.env)) {
      const code = (path ?? '/').replace(/^\/+/, '').split(/[?#/]/)[0] ?? '';
      await sendShortLink(this.shortLinks, code, clientIp(req), res);
      return;
    }
    const { html, embedFrameAncestors } = await this.publicSite.renderSitePage(
      host ?? '',
      path ?? '/',
    );
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (embedFrameAncestors !== null) {
      res.removeHeader('X-Frame-Options');
      res.setHeader('Content-Security-Policy', siteCsp(html, embedFrameAncestors));
    } else {
      res.setHeader('Content-Security-Policy', siteCsp(html));
    }
    res.status(200).send(html);
  }

  @Get('photos/:uploadId')
  async getPhoto(
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Query('w') w: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    // ?w=160|480|1024 → a smaller WebP copy. Its URL never changes content (a new photo is a
    // new upload id), so browsers may keep it for a year.
    const width = photoWidth(w);
    if (width) {
      const variant = await this.uploads.publicPhotoVariant(uploadId, width);
      res.setHeader('Content-Type', variant.contentType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader(
        'Cache-Control',
        variant.resized ? 'public, max-age=31536000, immutable' : 'public, max-age=86400',
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return new StreamableFile(variant.data);
    }
    const { upload, data } = await this.uploads.publicPhotoContent(uploadId);
    res.setHeader('Content-Type', upload.contentType);
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(data);
  }
}
