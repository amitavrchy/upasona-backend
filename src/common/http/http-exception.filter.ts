import { ArgumentsHost, Catch, HttpException, HttpStatus, Logger, type ExceptionFilter } from '@nestjs/common';

/** One error body for the whole API: { statusCode, error, message, requestId? }. Unexpected errors become a generic 500. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    if (host.getType() !== 'http') throw exception;
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<{ headersSent?: boolean; status(code: number): { json(body: unknown): void } }>();
    const req = ctx.getRequest<{ method: string; url: string; headers: Record<string, string | undefined> }>();
    if (res.headersSent) return;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const message = typeof body === 'string' ? body : ((body as { message?: unknown }).message ?? exception.message);
      return res.status(status).json({
        statusCode: status,
        error: HttpStatus[status] ?? 'Error',
        message,
        ...(typeof body === 'object' && body && 'errorCode' in body ? { errorCode: (body as { errorCode: unknown }).errorCode } : {}),
        ...(typeof body === 'object' && body && 'details' in body ? { details: (body as { details: unknown }).details } : {}),
      });
    }
    this.logger.error(`Unhandled error on ${req.method} ${req.url}`, exception instanceof Error ? exception.stack : String(exception));
    res.status(500).json({ statusCode: 500, error: 'INTERNAL_SERVER_ERROR', message: 'Something went wrong' });
  }
}
