import {
  Body,
  Delete,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { CookieOptions, Request, Response } from 'express';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { AppError } from '../../common/errors/app-error.js';
import { ok } from '../../common/http/response.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { InvitationsService } from '../users/invitations.service.js';
import {
  AcceptInvitationDto,
  AdminTwoFactorVerifyDto,
  AppConfigQueryDto,
  ChangePasswordDto,
  type ClientKind,
  ConfirmAuthenticatorDto,
  DeleteAccountDto,
  ForgotPasswordDto,
  LoginDto,
  OtpRequestDto,
  OtpVerifyDto,
  RefreshDto,
  RegisterOrganizationDto,
  ResetPasswordDto,
  SendTwoFactorCodeDto,
  StepUpVerifyDto,
  SwitchContextDto,
  SwitchOrgDto,
  UpdateMeDto,
} from './auth.dto.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { AuthService } from './auth.service.js';
import {
  AllowWhenMustChangePassword,
  AllowWhenSuspended,
  authContext,
  Public,
  sessionContext,
} from './decorators.js';
import { type IssuedSession, REFRESH_TTL_DAYS, SessionsService } from './sessions.service.js';
import { TRUSTED_DEVICE_TTL_DAYS, TwoFactorService } from './two-factor.service.js';

export const REFRESH_COOKIE = 'hodi_rt';
export const TRUSTED_DEVICE_COOKIE = 'hodi_td';
const COOKIE_PATH = '/api/v1/auth';

/**
 * Web: the refresh token lives in an httpOnly, SameSite=Strict cookie scoped to /api/v1/auth —
 * page scripts can't read it and cross-site requests never carry it (that, plus same-origin
 * hosting, is the CSRF protection for /auth/refresh and /auth/logout).
 * Mobile (`client: "mobile"`): the token is returned in the body for secure on-device storage.
 */
@ApiTags('Auth')
@AllowWhenSuspended()
@Controller('auth')
export class AuthController {
  private readonly cookie: CookieOptions;

  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
    private readonly invitations: InvitationsService,
    @Inject(ENV) env: Env,
  ) {
    this.cookie = {
      httpOnly: true,
      secure: env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: COOKIE_PATH,
    };
  }

  @Public()
  @Get('app-config')
  async appConfig(@Query() q: AppConfigQueryDto) {
    return ok(await this.auth.appConfig(q.versionCode));
  }

  @Public()
  @Post('register')
  @HttpCode(201)
  async register(@Body() dto: RegisterOrganizationDto, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.registerOrganization(dto), dto.client);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const trustedDeviceToken = req.cookies?.[TRUSTED_DEVICE_COOKIE] as string | undefined;
    const result = await this.auth.login(dto.identifier, dto.password, {
      client: dto.client,
      trustedDeviceToken,
    });
    if (result.kind === 'two_factor') {
      return ok(result.challenge);
    }
    return this.respond(res, result.session, dto.client);
  }

  @Public()
  @Post('login/2fa/send-code')
  @HttpCode(202)
  async sendTwoFactorCode(@Body() dto: SendTwoFactorCodeDto) {
    await this.auth.sendTwoFactorFallbackCode(dto.challengeToken);
    return ok({ sent: true });
  }

  @Public()
  @Post('login/2fa')
  @HttpCode(200)
  async verifyAdminTwoFactor(
    @Body() dto: AdminTwoFactorVerifyDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const out = await this.auth.verifyAdminTwoFactor(dto.challengeToken, dto.code, {
      client: dto.client,
      rememberDevice: dto.rememberDevice,
    });
    if (out.trustedDevice && (dto.client ?? 'web') === 'web') {
      res.cookie(TRUSTED_DEVICE_COOKIE, out.trustedDevice.rawToken, {
        ...this.cookie,
        maxAge: TRUSTED_DEVICE_TTL_DAYS * 24 * 3600 * 1000,
      });
    }
    return this.respond(res, out.session, dto.client);
  }

  @Public()
  @Post('otp/request')
  @HttpCode(202)
  async requestOtp(@Body() dto: OtpRequestDto) {
    await this.auth.requestLoginOtp(dto.phone);
    return ok({ sent: true });
  }

  @Public()
  @Post('otp/verify')
  @HttpCode(200)
  async verifyOtp(@Body() dto: OtpVerifyDto, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.verifyLoginOtp(dto.phone, dto.code), dto.client);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Body() dto: RefreshDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const raw = dto.refreshToken ?? (req.cookies?.[REFRESH_COOKIE] as string | undefined);
    if (!raw) throw AppError.unauthenticated('SESSION_REVOKED', 'Please sign in again');
    try {
      return this.respond(
        res,
        await this.sessions.refresh(raw),
        dto.client ?? (dto.refreshToken ? 'mobile' : 'web'),
      );
    } catch (e) {
      res.clearCookie(REFRESH_COOKIE, this.cookie);
      throw e;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(
    @Body() dto: RefreshDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.auth.logout(
      dto.refreshToken ?? (req.cookies?.[REFRESH_COOKIE] as string | undefined),
    );
    res.clearCookie(REFRESH_COOKIE, this.cookie);
  }

  @ApiBearerAuth()
  @Post('switch-org')
  @HttpCode(200)
  async switchOrg(@Body() dto: SwitchOrgDto) {
    const ctx = sessionContext();
    return ok(
      await this.sessions.switchOrg(
        ctx.userId,
        ctx.sessionId,
        dto.organizationId,
        dto.propertyId,
        dto.setAsDefault ?? true,
        dto.place,
      ),
    );
  }

  @ApiBearerAuth()
  @Post('switch-context')
  @HttpCode(200)
  async switchContext(@Body() dto: SwitchContextDto) {
    const ctx = sessionContext();
    return ok(
      await this.sessions.switchContext(ctx.userId, ctx.sessionId, ctx.orgId, {
        organizationId: dto.organizationId,
        propertyId: dto.propertyId,
        tenantId: dto.tenantId,
        homeId: dto.homeId,
        landlordId: dto.landlordId,
        place: dto.place,
        setAsDefault: dto.setAsDefault,
      }),
    );
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(202)
  async forgot(@Body() dto: ForgotPasswordDto) {
    await this.auth.forgotPassword(dto.identifier);
    return ok({ sent: true });
  }

  @Public()
  @Post('password/reset')
  @HttpCode(204)
  async reset(@Body() dto: ResetPasswordDto) {
    await this.auth.resetPassword(dto.identifier, dto.code, dto.newPassword);
  }

  @Public()
  @Get('invitations/:token')
  async previewInvitation(@Param('token') token: string) {
    return ok(await this.invitations.preview(token));
  }

  @Public()
  @Post('invitations/accept')
  @HttpCode(200)
  async acceptInvitation(
    @Body() dto: AcceptInvitationDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(res, await this.invitations.accept(dto.token, dto.password), dto.client);
  }

  @ApiBearerAuth()
  @Post('memberships/:membershipId/accept')
  @HttpCode(200)
  async acceptMyInvitation(@Param('membershipId', ParseUUIDPipe) membershipId: string) {
    const ctx = authContext();
    return ok(await this.invitations.acceptMine(ctx.userId, membershipId));
  }

  @ApiBearerAuth()
  @Get('step-up')
  async stepUpOptions() {
    return ok(await this.auth.getStepUpOptions());
  }

  @ApiBearerAuth()
  @Post('step-up/request')
  @HttpCode(202)
  async stepUpRequest() {
    await this.auth.requestStepUp();
    return ok({ sent: true });
  }

  @ApiBearerAuth()
  @Post('step-up/verify')
  @HttpCode(200)
  async stepUpVerify(@Body() dto: StepUpVerifyDto) {
    return ok(await this.auth.verifyStepUp(dto.code));
  }

  private respond(res: Response, session: IssuedSession, client: ClientKind = 'web') {
    if (client === 'mobile') {
      return ok({ ...session.payload, refreshToken: session.refreshToken });
    }
    res.cookie(REFRESH_COOKIE, session.refreshToken, {
      ...this.cookie,
      maxAge: REFRESH_TTL_DAYS * 24 * 3600 * 1000,
    });
    return ok(session.payload);
  }
}

@ApiTags('Me')
@ApiBearerAuth()
@AllowWhenSuspended()
@Controller('me')
export class MeController {
  private readonly authCookie: CookieOptions;

  constructor(
    private readonly sessions: SessionsService,
    private readonly auth: AuthService,
    private readonly twoFactor: TwoFactorService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly deletion: AccountDeletionService,
    @Inject(ENV) env: Env,
  ) {
    this.authCookie = {
      httpOnly: true,
      secure: env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: COOKIE_PATH,
    };
  }

  /** The session object (without tokens) for the current access token. */
  @AllowWhenMustChangePassword()
  @Get()
  async me() {
    const ctx = sessionContext();
    const {
      accessToken: _a,
      accessTokenExpiresAt: _e,
      ...rest
    } = await this.sessions.build(ctx.userId, ctx.orgId, ctx.sessionId);
    return ok(rest);
  }

  @Patch()
  async update(@Body() dto: UpdateMeDto) {
    const ctx = authContext();
    const before = await this.prisma.user.findUniqueOrThrow({ where: { id: ctx.userId } });
    const user = await this.prisma.user.update({
      where: { id: ctx.userId },
      data: {
        ...(dto.firstName !== undefined ? { firstName: dto.firstName.trim() } : {}),
        ...(dto.lastName !== undefined ? { lastName: dto.lastName.trim() } : {}),
      },
    });
    await this.audit.record({
      action: 'user.profile_update',
      entity: 'user',
      entityId: user.id,
      orgId: null,
      before: { firstName: before.firstName, lastName: before.lastName },
      after: { firstName: user.firstName, lastName: user.lastName },
    });
    return ok({
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      phone: user.phone,
    });
  }

  /** "My devices" (phase 26): where this account is signed in. */
  @Get('sessions')
  async sessionsList() {
    const ctx = sessionContext();
    return ok(await this.sessions.listForUser(ctx.userId, ctx.sessionId));
  }

  /** Signs one device out (this one too, if it's the current session). */
  @Delete('sessions/:id')
  @HttpCode(204)
  async endSession(@Param('id', ParseUUIDPipe) id: string) {
    await this.sessions.endOwnSession(authContext().userId, id);
  }

  @AllowWhenMustChangePassword()
  @Post('password')
  @HttpCode(204)
  async changePassword(@Body() dto: ChangePasswordDto, @Res({ passthrough: true }) res: Response) {
    await this.auth.changePassword(dto.currentPassword, dto.newPassword);
    res.clearCookie(TRUSTED_DEVICE_COOKIE, this.authCookie);
  }

  /** Two-step sign-in status, recovery-code count and remembered browsers (phase 26). */
  @Get('two-factor')
  async twoFactorStatus() {
    return ok(await this.twoFactor.getStatus(authContext().userId));
  }

  @Post('two-factor/authenticator')
  @HttpCode(200)
  async startAuthenticator() {
    return ok(await this.twoFactor.startSetup());
  }

  @Post('two-factor/authenticator/confirm')
  @HttpCode(200)
  async confirmAuthenticator(@Body() dto: ConfirmAuthenticatorDto) {
    return ok(await this.twoFactor.confirmSetup(dto.code));
  }

  @Delete('two-factor/authenticator')
  @HttpCode(204)
  async disableAuthenticator(@Res({ passthrough: true }) res: Response) {
    await this.twoFactor.disable();
    res.clearCookie(TRUSTED_DEVICE_COOKIE, this.authCookie);
  }

  @Post('two-factor/recovery-codes')
  @HttpCode(200)
  async regenerateRecoveryCodes() {
    return ok(await this.twoFactor.regenerateRecoveryCodes());
  }

  @Delete('trusted-devices/:id')
  @HttpCode(204)
  async revokeTrustedDevice(@Param('id', ParseUUIDPipe) id: string) {
    await this.twoFactor.revokeTrustedDevice(authContext().userId, id);
  }

  @Delete('trusted-devices')
  @HttpCode(204)
  async revokeAllTrustedDevices(@Res({ passthrough: true }) res: Response) {
    await this.twoFactor.revokeAllTrustedDevices(authContext().userId);
    res.clearCookie(TRUSTED_DEVICE_COOKIE, this.authCookie);
  }

  /**
   * Deletes the signed-in person's account (soft delete; see AccountDeletionService). Needs a
   * step-up code: `POST /auth/step-up/request`, `/verify`, then this with `X-Step-Up`.
   */
  @AllowWhenMustChangePassword()
  @Post('delete')
  @HttpCode(204)
  async deleteAccount(@Body() dto: DeleteAccountDto) {
    await this.deletion.deleteOwnAccount(dto.reason);
  }
}
