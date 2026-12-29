import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard.js';
import { Permissions } from '../../auth/permissions.decorator.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser } from '../../auth/current-user.decorator.js';
import type { RequestUser } from '../../auth/auth.types.js';
import { requireUser } from '../../common/request-user.js';
import { InvoiceRagService } from './invoice-rag.service.js';
import { RagReindexDto } from './rag-reindex.dto.js';

@Controller('assistant/rag')
@UseGuards(AuthGuard, PermissionsGuard)
export class InvoiceRagController {
  constructor(private readonly rag: InvoiceRagService) {}

  @Get('status')
  @Permissions('invoices.read')
  status(@CurrentUser() user: RequestUser | undefined) {
    return this.rag.status(requireUser(user));
  }

  @Post('reindex')
  @Permissions('invoices.manage')
  reindex(@CurrentUser() user: RequestUser | undefined, @Body() body: RagReindexDto) {
    const u = requireUser(user);
    if (body?.invoiceId) return this.rag.reindexInvoice(u, body.invoiceId);
    return this.rag.reindexAllValidated(u);
  }
}
