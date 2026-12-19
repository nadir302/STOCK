export interface RequestUser {
  userId: string;
  organizationId: string;
  organizationSlug: string;
  email: string;
  permissions: string[];
  tokenJti: string;
  tokenExpiresAt: Date;
}

export interface AuthenticatedRequest extends Request {
  user?: RequestUser;
}
