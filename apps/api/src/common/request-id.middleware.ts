import { randomUUID } from 'node:crypto';
import { Injectable, NestMiddleware } from '@nestjs/common';

export const REQUEST_ID_HEADER = 'x-request-id';

type Req = { header: (name: string) => string | undefined; [k: string]: any };
type Res = { setHeader: (name: string, value: string) => void };
type Next = () => void;

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Req, res: Res, next: Next) {
    // Server-generated only. Client-supplied X-Request-Id is intentionally
    // ignored to keep audit/error correlation trustworthy.
    const requestId = randomUUID();
    req.requestId = requestId;
    res.setHeader(REQUEST_ID_HEADER, requestId);
    next();
  }
}
