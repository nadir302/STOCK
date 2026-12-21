import { Body, Controller, Get, Param, Post, Query, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { IdempotencyKey } from '../common/idempotency.js';
import { AdminService } from './admin.service.js';
import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

class InviteUserDto { @IsString() @MaxLength(320) email!: string; @IsString() @MaxLength(160) displayName!: string; }
class AcceptInvitationDto { @IsString() @MaxLength(100) organizationSlug!: string; @IsString() @MaxLength(500) token!: string; @IsString() @MinLength(8) @MaxLength(200) password!: string; }
class CreateRoleDto { @IsString() @MaxLength(64) code!: string; @IsString() @MaxLength(120) name!: string; @IsOptional() @IsString() @MaxLength(500) description?: string; }
class UpdateRoleDto { @IsString() @MaxLength(120) name!: string; @IsOptional() @IsString() @MaxLength(500) description?: string; }
class PermissionBodyDto { @IsString() @MaxLength(100) permissionCode!: string; }
class AssignRoleDto { @IsUUID() roleId!: string; }

@Controller('admin')
@UseGuards(AuthGuard, PermissionsGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('users') @Permissions('users.read')
  listUsers(@CurrentUser() user: RequestUser | undefined) { return this.admin.listUsers(requireUser(user)); }

  @Get('users/:id') @Permissions('users.read')
  getUser(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string) { return this.admin.getUser(requireUser(user), id); }

  @Post('users/invite') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) @Permissions('users.manage')
  invite(@CurrentUser() user: RequestUser | undefined, @Body() body: InviteUserDto, @IdempotencyKey() idem: string) { return this.admin.inviteUser(requireUser(user), body, idem); }

  @Get('invitations') @Permissions('users.read')
  listInvitations(@CurrentUser() user: RequestUser | undefined) { return this.admin.listInvitations(requireUser(user)); }

  @Post('invitations/:id/revoke') @Permissions('users.manage')
  revokeInvitation(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @IdempotencyKey() idem: string) { return this.admin.revokeInvitation(requireUser(user), id, idem); }

  @Post('users/:id/deactivate') @Permissions('users.manage')
  deactivate(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @IdempotencyKey() idem: string) { return this.admin.deactivateUser(requireUser(user), id, idem); }

  @Post('users/:id/reactivate') @Permissions('users.manage')
  reactivate(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @IdempotencyKey() idem: string) { return this.admin.reactivateUser(requireUser(user), id, idem); }

  @Post('users/:id/roles/assign') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) @Permissions('users.manage')
  assignRole(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: AssignRoleDto, @IdempotencyKey() idem: string) { return this.admin.assignRole(requireUser(user), id, body, idem); }

  @Post('users/:id/roles/remove') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) @Permissions('users.manage')
  removeRole(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: AssignRoleDto, @IdempotencyKey() idem: string) { return this.admin.removeRole(requireUser(user), id, body, idem); }

  @Get('roles') @Permissions('roles.read')
  listRoles(@CurrentUser() user: RequestUser | undefined) { return this.admin.listRoles(requireUser(user)); }

  @Post('roles') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) @Permissions('roles.manage')
  createRole(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateRoleDto, @IdempotencyKey() idem: string) { return this.admin.createRole(requireUser(user), body, idem); }

  @Post('roles/:id/update') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) @Permissions('roles.manage')
  updateRole(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: UpdateRoleDto, @IdempotencyKey() idem: string) { return this.admin.updateRole(requireUser(user), id, body, idem); }

  @Post('roles/:id/delete') @Permissions('roles.manage')
  deleteRole(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @IdempotencyKey() idem: string) { return this.admin.deleteRole(requireUser(user), id, idem); }

  @Post('roles/:id/permissions/grant') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) @Permissions('roles.manage')
  grantPerm(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: PermissionBodyDto, @IdempotencyKey() idem: string) { return this.admin.grantPermission(requireUser(user), id, body, idem); }

  @Post('roles/:id/permissions/revoke') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) @Permissions('roles.manage')
  revokePerm(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: PermissionBodyDto, @IdempotencyKey() idem: string) { return this.admin.revokePermission(requireUser(user), id, body, idem); }

  @Get('audit-logs') @Permissions('users.read')
  auditLogs(@CurrentUser() user: RequestUser | undefined, @Query() q: { limit?: string; cursor?: string }) { return this.admin.listAuditLogs(requireUser(user), q ?? {}); }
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
