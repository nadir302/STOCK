import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { IdempotencyKey } from '../common/idempotency.js';
import { requireUser } from '../common/request-user.js';
import { MAX_INVOICE_FILE_BYTES } from './invoice-storage.js';
import { InvoicesService } from './invoices.service.js';
import {
  ExtractSupplierInvoiceDto,
  ListSupplierInvoicesQueryDto,
  MatchSupplierInvoiceDto,
  RejectSupplierInvoiceDto,
  UpdateSupplierInvoiceDto,
  UploadSupplierInvoiceDto,
  ValidateSupplierInvoiceDto,
} from './dto/invoice.dto.js';

const STRICT_BODY_PIPE = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

@Controller()
@UseGuards(AuthGuard, PermissionsGuard)
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get('invoices/readiness')
  @Permissions('invoices.read')
  readiness() {
    return this.invoices.readiness();
  }

  @Get('supplier-invoices')
  @Permissions('invoices.read')
  @UsePipes(STRICT_BODY_PIPE)
  list(@CurrentUser() user: RequestUser | undefined, @Query() query: ListSupplierInvoicesQueryDto) {
    return this.invoices.list(requireUser(user), query ?? {});
  }

  @Post('supplier-invoices')
  @Permissions('invoices.manage')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_INVOICE_FILE_BYTES, files: 1, fields: 10, fieldSize: 64 * 1024 },
    }),
  )
  @UsePipes(STRICT_BODY_PIPE)
  upload(
    @CurrentUser() user: RequestUser | undefined,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: UploadSupplierInvoiceDto,
    @IdempotencyKey() idemKey: string,
    @Req() req: Request,
  ) {
    return this.invoices.upload(
      requireUser(user),
      file,
      body ?? {},
      idemKey,
      (req as any).requestId ?? null,
    );
  }

  @Get('supplier-invoices/:id')
  @Permissions('invoices.read')
  detail(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string) {
    return this.invoices.getDetail(requireUser(user), id);
  }

  @Get('supplier-invoices/:id/file')
  @Permissions('invoices.read')
  async file(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const file = await this.invoices.getFile(requireUser(user), id);
    const asciiName = file.filename.replace(/[^A-Za-z0-9._-]/g, '_');
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Length', String(file.buffer.length));
    res.setHeader('Content-Disposition', `inline; filename="${asciiName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.end(file.buffer);
  }

  @Post('supplier-invoices/:id/extract')
  @Permissions('invoices.manage')
  @UsePipes(STRICT_BODY_PIPE)
  extract(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: ExtractSupplierInvoiceDto,
    @IdempotencyKey() idemKey: string,
    @Req() req: Request,
  ) {
    return this.invoices.extract(
      requireUser(user),
      id,
      body ?? {},
      idemKey,
      (req as any).requestId ?? null,
    );
  }

  @Post('supplier-invoices/:id/update')
  @Permissions('invoices.manage')
  @UsePipes(STRICT_BODY_PIPE)
  update(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: UpdateSupplierInvoiceDto,
    @IdempotencyKey() idemKey: string,
    @Req() req: Request,
  ) {
    return this.invoices.update(
      requireUser(user),
      id,
      body ?? {},
      idemKey,
      (req as any).requestId ?? null,
    );
  }

  @Post('supplier-invoices/:id/match')
  @Permissions('invoices.manage')
  @UsePipes(STRICT_BODY_PIPE)
  match(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: MatchSupplierInvoiceDto,
    @IdempotencyKey() idemKey: string,
    @Req() req: Request,
  ) {
    return this.invoices.match(
      requireUser(user),
      id,
      body ?? {},
      idemKey,
      (req as any).requestId ?? null,
    );
  }

  @Post('supplier-invoices/:id/validate')
  @Permissions('invoices.validate')
  @UsePipes(STRICT_BODY_PIPE)
  validate(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: ValidateSupplierInvoiceDto,
    @IdempotencyKey() idemKey: string,
    @Req() req: Request,
  ) {
    return this.invoices.validate(
      requireUser(user),
      id,
      body ?? {},
      idemKey,
      (req as any).requestId ?? null,
    );
  }

  @Post('supplier-invoices/:id/reject')
  @Permissions('invoices.validate')
  @UsePipes(STRICT_BODY_PIPE)
  reject(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: RejectSupplierInvoiceDto,
    @IdempotencyKey() idemKey: string,
    @Req() req: Request,
  ) {
    return this.invoices.reject(
      requireUser(user),
      id,
      body ?? {},
      idemKey,
      (req as any).requestId ?? null,
    );
  }
}
