import { Body, Controller, Post, UsePipes, ValidationPipe } from '@nestjs/common';
import { IdempotencyKey } from '../common/idempotency.js';
import { AdminService } from './admin.service.js';
import { IsString, MaxLength, MinLength } from 'class-validator';

class AcceptInvitationDto {
  @IsString() @MaxLength(100) organizationSlug!: string;
  @IsString() @MaxLength(500) token!: string;
  @IsString() @MinLength(8) @MaxLength(200) password!: string;
}

@Controller('admin/invitations')
export class InvitationAcceptController {
  constructor(private readonly admin: AdminService) {}

  @Post('accept')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  accept(@Body() body: AcceptInvitationDto, @IdempotencyKey() idem: string) {
    return this.admin.acceptInvitation(body, idem);
  }
}
