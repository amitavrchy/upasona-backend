import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { resolveLocale, type Locale } from '../localized.js';

/** The caller's content locale: ?lang=, then Accept-Language, then the signed-in user's locale, then bn. */
export const ReqLocale = createParamDecorator((_: unknown, ctx: ExecutionContext): Locale => {
  const req = ctx.switchToHttp().getRequest<{
    query?: Record<string, string>;
    headers: Record<string, string | undefined>;
    user?: { locale?: string };
  }>();
  return resolveLocale(req.query?.lang ?? req.headers['accept-language'] ?? req.user?.locale);
});
