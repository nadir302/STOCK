import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { ForecastsModule } from '../forecasts/forecasts.module.js';
import { AssistantController } from './assistant.controller.js';
import { AssistantService } from './assistant.service.js';
import { InvoiceRagController } from './rag/invoice-rag.controller.js';
import { InvoiceRagService } from './rag/invoice-rag.service.js';
import { OllamaEmbeddingClient } from './rag/ollama-embedding.client.js';

@Module({
  imports: [DatabaseModule, AuthModule, ForecastsModule],
  controllers: [AssistantController, InvoiceRagController],
  providers: [AssistantService, InvoiceRagService, OllamaEmbeddingClient],
  exports: [InvoiceRagService],
})
export class AssistantModule {}
