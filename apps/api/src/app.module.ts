import { Module } from '@nestjs/common';
import { AccessModule } from './access/access.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { ManufacturingModule } from './operations/manufacturing.module.js';
import { SupplyChainModule } from './operations/supply-chain.module.js';
import { WarehousesModule } from './warehouses/warehouses.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { ForecastsModule } from './forecasts/forecasts.module.js';
import { TransfersModule } from './transfers/transfers.module.js';
import { AdminModule } from './admin/admin.module.js';
import { TransportationModule } from './transportation/transportation.module.js';
import { ScanModule } from './scan/scan.module.js';
import { AssistantModule } from './assistant/assistant.module.js';
import { InvoicesModule } from './invoices/invoices.module.js';

@Module({
  imports: [
    DatabaseModule,
    HealthModule,
    AccessModule,
    AuditModule,
    AuthModule,
    CatalogModule,
    WarehousesModule,
    InventoryModule,
    ManufacturingModule,
    SupplyChainModule,
    ReportsModule,
    ForecastsModule,
    TransfersModule,
    AdminModule,
    TransportationModule,
    ScanModule,
    AssistantModule,
    InvoicesModule,
  ],
})
export class AppModule {}
