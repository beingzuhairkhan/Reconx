import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { AuthModule } from "./auth/auth.module";
import { DashboardModule } from "./dashboard/dashboard.module";
import { ImportsModule } from "./imports/imports.module";
import { SlackModule } from "./integrations/slack.module";
import { LedgerModule } from "./ledger/ledger.module";
import { OperationsModule } from "./operations/operations.module";
import { RecordsModule } from "./records/records.module";
import { ReconciliationModule } from "./reconciliation/reconciliation.module";
import { ReportsModule } from "./reports/reports.module";
import { WebhooksModule } from "./webhooks/webhooks.module";

@Module({
  imports: [
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 300 }]),
    AuthModule,
    WebhooksModule,
    DashboardModule,
    ReconciliationModule,
    RecordsModule,
    ImportsModule,
    SlackModule,
    LedgerModule,
    ReportsModule,
    OperationsModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
