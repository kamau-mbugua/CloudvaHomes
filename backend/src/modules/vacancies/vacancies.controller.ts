import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { RequirePermission } from '../auth/decorators.js';
import {
  CreateVacancyDto,
  ListVacanciesQueryDto,
  PublishVacancyDto,
  SaveVacancyPhotosDto,
  UpdateVacancyDto,
} from './vacancies.dto.js';
import { VacanciesService } from './vacancies.service.js';

@ApiTags('Vacancies')
@ApiBearerAuth()
@Controller('vacancies')
export class VacanciesController {
  constructor(private readonly vacancies: VacanciesService) {}

  @Get()
  @RequirePermission('vacancies:view')
  list(@Query() q: ListVacanciesQueryDto) {
    return this.vacancies.list(q);
  }

  @Get(':id')
  @RequirePermission('vacancies:view')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.vacancies.get(id));
  }

  @Post()
  @RequirePermission('vacancies:update')
  async create(@Body() dto: CreateVacancyDto) {
    return ok(await this.vacancies.create(dto));
  }

  @Patch(':id')
  @RequirePermission('vacancies:update')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateVacancyDto) {
    return ok(await this.vacancies.update(id, dto));
  }

  @Put(':id/photos')
  @RequirePermission('vacancies:update')
  async savePhotos(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveVacancyPhotosDto) {
    return ok(await this.vacancies.savePhotos(id, dto));
  }

  @Get(':id/waitlist-matches')
  @RequirePermission('vacancies:view')
  async waitlistMatches(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.vacancies.waitlistMatches(id));
  }

  @Post(':id/publish')
  @HttpCode(200)
  @RequirePermission('vacancies:update')
  async publish(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PublishVacancyDto) {
    return ok(await this.vacancies.publish(id, dto));
  }

  @Post(':id/unpublish')
  @HttpCode(200)
  @RequirePermission('vacancies:update')
  async unpublish(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.vacancies.unpublish(id));
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @RequirePermission('vacancies:update')
  async withdraw(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.vacancies.withdraw(id));
  }

  @Get(':id/share')
  @RequirePermission('vacancies:view')
  async share(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.vacancies.share(id));
  }
}
