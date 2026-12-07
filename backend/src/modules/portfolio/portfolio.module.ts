import { InspectionsController } from './inspections/inspections.controller.js';
import { InspectionsService } from './inspections/inspections.service.js';
import { Module } from '@nestjs/common';
import { RentChangesService } from './tenancies/rent-changes.service.js';
import { FilesModule } from '../files/files.module.js';
import { JobsGuard, JobTokenVerifier } from '../jobs/job-auth.js';
import {
  UnitCategoriesController,
  UnitFeaturesController,
  UnitTypesController,
} from './catalog/catalog.controller.js';
import { CatalogService } from './catalog/catalog.service.js';
import { EstateDocumentsController } from './estate-documents/estate-documents.controller.js';
import { EstateDocumentsService } from './estate-documents/estate-documents.service.js';
import { IdNumbers } from './id-numbers.js';
import { LandlordsController } from './landlords/landlords.controller.js';
import { LandlordsService } from './landlords/landlords.service.js';
import { PropertiesController } from './properties/properties.controller.js';
import { PropertiesService } from './properties/properties.service.js';
import { LeaseAddendaController } from './tenancies/lease-addenda.controller.js';
import { LeaseAddendaService } from './tenancies/lease-addenda.service.js';
import {
  PublicLeaseSigningController,
  StaffLeaseSigningController,
} from './tenancies/lease-signing.controller.js';
import { LeaseSigningService } from './tenancies/lease-signing.service.js';
import { LeaseTemplatesController } from './tenancies/lease-templates.controller.js';
import { LeaseTemplatesService } from './tenancies/lease-templates.service.js';
import {
  PublicRenewalOffersController,
  RenewalJobsController,
  StaffRenewalOffersController,
} from './tenancies/renewal-offers.controller.js';
import { RenewalOffersService } from './tenancies/renewal-offers.service.js';
import { TenanciesController } from './tenancies/tenancies.controller.js';
import { TenanciesService } from './tenancies/tenancies.service.js';
import { TenantsController } from './tenants/tenants.controller.js';
import { TenantsService } from './tenants/tenants.service.js';
import { UnitsController } from './units/units.controller.js';
import { UnitsService } from './units/units.service.js';

/**
 * Portfolio (phase 2): what an organisation manages and who lives there — landlords
 * (agencies), properties, unit setup lists, units, tenants and tenancies.
 */
@Module({
  imports: [FilesModule],
  controllers: [
    LandlordsController,
    PropertiesController,
    UnitTypesController,
    UnitCategoriesController,
    UnitFeaturesController,
    UnitsController,
    TenantsController,
    TenanciesController,
    LeaseTemplatesController,
    LeaseAddendaController,
    StaffLeaseSigningController,
    PublicLeaseSigningController,
    StaffRenewalOffersController,
    PublicRenewalOffersController,
    RenewalJobsController,
    InspectionsController,
    EstateDocumentsController,
  ],
  providers: [
    IdNumbers,
    LandlordsService,
    PropertiesService,
    CatalogService,
    UnitsService,
    TenantsService,
    TenanciesService,
    LeaseTemplatesService,
    LeaseAddendaService,
    LeaseSigningService,
    RenewalOffersService,
    RentChangesService,
    InspectionsService,
    EstateDocumentsService,
    JobTokenVerifier,
    JobsGuard,
  ],
  exports: [
    IdNumbers,
    PropertiesService,
    UnitsService,
    TenantsService,
    TenanciesService,
    LeaseTemplatesService,
    LeaseAddendaService,
    LeaseSigningService,
    RenewalOffersService,
    RentChangesService,
    InspectionsService,
    EstateDocumentsService,
    JobTokenVerifier,
    JobsGuard,
  ],
})
export class PortfolioModule {}
