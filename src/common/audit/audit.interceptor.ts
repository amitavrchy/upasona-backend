import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { tap } from 'rxjs';
import { AuditService } from './audit.service.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Writes every successful mutation under /admin to the audit log: who, what route,
 * which entity, the (redacted) request body. Entity type comes from the path: /admin/<type>/<id>.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<{
      method: string;
      path: string;
      params: Record<string, string>;
      body: unknown;
      ip?: string;
      clientIp?: string;
      headers: Record<string, string | undefined>;
      user?: { id: string };
    }>();
    if (!MUTATING.has(req.method) || !req.path.startsWith('/admin/')) return next.handle();

    const segments = req.path.split('/').filter(Boolean).slice(1); // drop "admin"
    return next.handle().pipe(
      tap((result: unknown) => {
        const resultId = (result as { id?: unknown } | null)?.id;
        void this.audit.record({
          actorId: req.user?.id,
          action: `${req.method} ${req.path}`,
          entityType: segments.filter((s) => !/^[0-9a-f-]{36}$/i.test(s)).join('.'),
          entityId: req.params?.id ?? (typeof resultId === 'string' ? resultId : undefined),
          diff: req.body,
          ip: req.clientIp ?? req.ip,
          userAgent: req.headers['user-agent'],
        });
      }),
    );
  }
}
