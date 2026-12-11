import { createHmac, timingSafeEqual } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { GatewayName } from './donations.schema.js';

/** Decimal places per currency; amounts are stored in minor units. */
export const CURRENCY_DECIMALS: Record<string, number> = { BDT: 2, INR: 2, USD: 2, EUR: 2, GBP: 2, CAD: 2, AUD: 2, SGD: 2, AED: 2, MYR: 2, NZD: 2, JPY: 0 };
export const SUPPORTED_CURRENCIES = Object.keys(CURRENCY_DECIMALS);

export function toMajor(amount: number, currency: string): string {
  const d = CURRENCY_DECIMALS[currency] ?? 2;
  return (amount / 10 ** d).toFixed(d);
}
export function toMinor(major: string | number, currency: string): number {
  const d = CURRENCY_DECIMALS[currency] ?? 2;
  return Math.round(Number(major) * 10 ** d);
}

export interface CheckoutInput {
  donationId: string;
  amount: number;
  currency: string;
  description: string;
  donor: { name: string | null; email: string | null; phone: string | null };
  /** Where the gateway sends the donor back (our callback, which then redirects to the app). */
  returnUrl: string;
  cancelUrl: string;
  notifyUrl: string;
}
export interface CheckoutResult {
  gatewayRef: string;
  /** Hosted payment page; null when the client opens the gateway's own SDK (Razorpay). */
  redirectUrl: string | null;
  clientData?: Record<string, unknown>;
}
export interface GatewayEvent {
  eventId: string;
  type: string;
  status: 'succeeded' | 'failed' | 'cancelled' | 'refunded' | 'pending';
  /** One of these finds the donation. */
  gatewayRef?: string;
  paymentId?: string;
  donationId?: string;
  amount?: number;
  currency?: string;
  raw: unknown;
}
export interface WebhookRequest {
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer;
  body: unknown;
}

export interface PaymentGateway {
  readonly name: GatewayName;
  readonly currencies: string[];
  readonly configured: boolean;
  createCheckout(input: CheckoutInput): Promise<CheckoutResult>;
  /** Verify a webhook/IPN and normalise it; null = not relevant. Throws on a bad signature. */
  handleWebhook?(req: WebhookRequest): Promise<GatewayEvent | null>;
  /** The donor's return from the gateway (bKash execute, SSLCommerz validation, Razorpay signature). */
  handleReturn?(params: Record<string, string>, donation: { gatewayRef: string | null; id: string }): Promise<GatewayEvent | null>;
  /** Ask the gateway for the current state (reconciliation of stuck payments). */
  query?(donation: { id: string; gatewayRef: string | null; gatewayPaymentId: string | null; currency: string }): Promise<GatewayEvent | null>;
  refund?(donation: { gatewayPaymentId: string | null; amount: number; currency: string }): Promise<{ refundId: string }>;
}

export class InvalidSignatureError extends Error {}

const header = (h: WebhookRequest['headers'], name: string) => {
  const v = h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};
function safeEqualHex(a: string, b: string) {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}
async function json<T>(res: Response, what: string): Promise<T> {
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!res.ok) throw new Error(`${what} failed (${res.status}): ${typeof body === 'string' ? body.slice(0, 200) : JSON.stringify(body).slice(0, 300)}`);
  return body as T;
}

// ---------------------------------------------------------------- Stripe

/** Stripe Checkout Sessions; webhooks are verified with the `Stripe-Signature` HMAC (5-minute tolerance). */
export class StripeGateway implements PaymentGateway {
  readonly name = 'stripe' as const;
  readonly currencies = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'SGD', 'AED', 'NZD', 'MYR', 'JPY', 'INR', 'BDT'];
  constructor(
    private readonly secretKey: string | undefined,
    private readonly webhookSecret: string | undefined,
    private readonly base = 'https://api.stripe.com',
  ) {}
  get configured() {
    return Boolean(this.secretKey && this.webhookSecret);
  }

  private call<T>(method: 'GET' | 'POST', path: string, form?: Record<string, string>) {
    return fetch(`${this.base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      ...(form ? { body: new URLSearchParams(form).toString() } : {}),
      signal: AbortSignal.timeout(20_000),
    }).then((r) => json<T>(r, `Stripe ${path}`));
  }

  async createCheckout(i: CheckoutInput): Promise<CheckoutResult> {
    const s = await this.call<{ id: string; url: string }>('POST', '/v1/checkout/sessions', {
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': i.currency.toLowerCase(),
      'line_items[0][price_data][unit_amount]': String(i.amount),
      'line_items[0][price_data][product_data][name]': i.description.slice(0, 250),
      success_url: `${i.returnUrl}${i.returnUrl.includes('?') ? '&' : '?'}session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: i.cancelUrl,
      client_reference_id: i.donationId,
      'metadata[donationId]': i.donationId,
      'payment_intent_data[metadata][donationId]': i.donationId,
      submit_type: 'donate',
      ...(i.donor.email ? { customer_email: i.donor.email } : {}),
    });
    return { gatewayRef: s.id, redirectUrl: s.url };
  }

  /** Verify `t=…,v1=…` over "<t>.<raw body>". */
  verify(raw: Buffer, signature: string | undefined, now = Date.now()) {
    if (!signature || !this.webhookSecret) throw new InvalidSignatureError('Missing signature');
    const parts = Object.fromEntries(signature.split(',').map((p) => p.split('=') as [string, string]));
    const t = Number(parts.t);
    const expected = createHmac('sha256', this.webhookSecret).update(`${t}.${raw.toString('utf8')}`).digest('hex');
    const ok = signature
      .split(',')
      .filter((p) => p.startsWith('v1='))
      .some((p) => safeEqualHex(p.slice(3), expected));
    if (!ok) throw new InvalidSignatureError('Bad signature');
    if (!t || Math.abs(now / 1000 - t) > 300) throw new InvalidSignatureError('Signature timestamp outside tolerance');
  }

  handleWebhook(req: WebhookRequest): Promise<GatewayEvent | null> {
    this.verify(req.rawBody, header(req.headers, 'stripe-signature'));
    const e = JSON.parse(req.rawBody.toString('utf8')) as { id: string; type: string; data: { object: Record<string, any> } };
    const o = e.data.object;
    const session = (status: GatewayEvent['status']): GatewayEvent => ({
      eventId: e.id,
      type: e.type,
      status,
      gatewayRef: o.id,
      paymentId: o.payment_intent ?? undefined,
      donationId: o.client_reference_id ?? o.metadata?.donationId,
      amount: o.amount_total,
      currency: String(o.currency ?? '').toUpperCase(),
      raw: { id: o.id, payment_status: o.payment_status },
    });
    switch (e.type) {
      case 'checkout.session.completed':
        return Promise.resolve(session(o.payment_status === 'paid' || o.payment_status === 'no_payment_required' ? 'succeeded' : 'pending'));
      case 'checkout.session.async_payment_succeeded':
        return Promise.resolve(session('succeeded'));
      case 'checkout.session.async_payment_failed':
        return Promise.resolve(session('failed'));
      case 'checkout.session.expired':
        return Promise.resolve(session('cancelled'));
      case 'charge.refunded':
        return Promise.resolve(o.refunded ? { eventId: e.id, type: e.type, status: 'refunded', paymentId: o.payment_intent, raw: { id: o.id } } : null);
      default:
        return Promise.resolve(null);
    }
  }

  async query(d: { gatewayRef: string | null }): Promise<GatewayEvent | null> {
    if (!d.gatewayRef) return null;
    const s = await this.call<Record<string, any>>('GET', `/v1/checkout/sessions/${encodeURIComponent(d.gatewayRef)}`);
    const status: GatewayEvent['status'] = s.payment_status === 'paid' ? 'succeeded' : s.status === 'expired' ? 'cancelled' : 'pending';
    return { eventId: `query:${s.id}:${status}`, type: 'query', status, gatewayRef: s.id, paymentId: s.payment_intent ?? undefined, amount: s.amount_total, currency: String(s.currency ?? '').toUpperCase(), raw: { status: s.status } };
  }

  async refund(d: { gatewayPaymentId: string | null }) {
    if (!d.gatewayPaymentId) throw new Error('No captured payment to refund');
    const r = await this.call<{ id: string }>('POST', '/v1/refunds', { payment_intent: d.gatewayPaymentId });
    return { refundId: r.id };
  }
}

// ---------------------------------------------------------------- Razorpay

/** Razorpay Orders + Standard Checkout (client SDK); payment and webhook signatures are HMAC-SHA256. */
export class RazorpayGateway implements PaymentGateway {
  readonly name = 'razorpay' as const;
  readonly currencies = ['INR'];
  constructor(
    private readonly keyId: string | undefined,
    private readonly keySecret: string | undefined,
    private readonly webhookSecret: string | undefined,
    private readonly base = 'https://api.razorpay.com',
  ) {}
  get configured() {
    return Boolean(this.keyId && this.keySecret);
  }
  private call<T>(method: 'GET' | 'POST', path: string, body?: unknown) {
    return fetch(`${this.base}${path}`, {
      method,
      headers: { Authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    }).then((r) => json<T>(r, `Razorpay ${path}`));
  }

  async createCheckout(i: CheckoutInput): Promise<CheckoutResult> {
    const order = await this.call<{ id: string }>('POST', '/v1/orders', { amount: i.amount, currency: i.currency, receipt: i.donationId.slice(0, 40), notes: { donationId: i.donationId } });
    return {
      gatewayRef: order.id,
      redirectUrl: null,
      clientData: { keyId: this.keyId, orderId: order.id, amount: i.amount, currency: i.currency, name: 'Upasona', description: i.description, prefill: { name: i.donor.name, email: i.donor.email, contact: i.donor.phone } },
    };
  }

  /** The client posts back razorpay_order_id, razorpay_payment_id and razorpay_signature. */
  handleReturn(p: Record<string, string>, d: { gatewayRef: string | null }): Promise<GatewayEvent | null> {
    const expected = createHmac('sha256', this.keySecret ?? '').update(`${d.gatewayRef}|${p.razorpay_payment_id}`).digest('hex');
    if (!p.razorpay_signature || p.razorpay_order_id !== d.gatewayRef || !safeEqualHex(p.razorpay_signature, expected)) throw new InvalidSignatureError('Bad payment signature');
    return Promise.resolve({ eventId: `pay:${p.razorpay_payment_id}`, type: 'checkout.verify', status: 'succeeded', gatewayRef: d.gatewayRef ?? undefined, paymentId: p.razorpay_payment_id, raw: { order: p.razorpay_order_id } });
  }

  handleWebhook(req: WebhookRequest): Promise<GatewayEvent | null> {
    const sig = header(req.headers, 'x-razorpay-signature');
    const expected = createHmac('sha256', this.webhookSecret ?? '').update(req.rawBody).digest('hex');
    if (!this.webhookSecret || !sig || !safeEqualHex(sig, expected)) throw new InvalidSignatureError('Bad signature');
    const e = JSON.parse(req.rawBody.toString('utf8')) as { event: string; payload: Record<string, { entity: Record<string, any> }> };
    const eventId = header(req.headers, 'x-razorpay-event-id') ?? `${e.event}:${e.payload.payment?.entity.id ?? e.payload.refund?.entity.id}`;
    const p = e.payload.payment?.entity;
    if ((e.event === 'payment.captured' || e.event === 'order.paid') && p) {
      return Promise.resolve({ eventId, type: e.event, status: 'succeeded', gatewayRef: p.order_id, paymentId: p.id, amount: p.amount, currency: p.currency, raw: { id: p.id } });
    }
    if (e.event === 'payment.failed' && p) return Promise.resolve({ eventId, type: e.event, status: 'failed', gatewayRef: p.order_id, paymentId: p.id, raw: { id: p.id, error: p.error_description } });
    const r = e.payload.refund?.entity;
    if (e.event === 'refund.processed' && r) return Promise.resolve({ eventId, type: e.event, status: 'refunded', paymentId: r.payment_id, raw: { id: r.id } });
    return Promise.resolve(null);
  }

  async query(d: { gatewayRef: string | null }): Promise<GatewayEvent | null> {
    if (!d.gatewayRef) return null;
    const res = await this.call<{ items: { id: string; status: string; amount: number; currency: string }[] }>('GET', `/v1/orders/${encodeURIComponent(d.gatewayRef)}/payments`);
    const captured = res.items.find((p) => p.status === 'captured');
    if (captured) return { eventId: `pay:${captured.id}`, type: 'query', status: 'succeeded', gatewayRef: d.gatewayRef, paymentId: captured.id, amount: captured.amount, currency: captured.currency, raw: null };
    return null;
  }

  async refund(d: { gatewayPaymentId: string | null; amount: number }) {
    if (!d.gatewayPaymentId) throw new Error('No captured payment to refund');
    const r = await this.call<{ id: string }>('POST', `/v1/payments/${encodeURIComponent(d.gatewayPaymentId)}/refund`, { amount: d.amount });
    return { refundId: r.id };
  }
}

// ---------------------------------------------------------------- SSLCommerz

/** SSLCommerz hosted checkout; IPN and return callbacks are confirmed with the validation API. */
export class SslCommerzGateway implements PaymentGateway {
  readonly name = 'sslcommerz' as const;
  readonly currencies = ['BDT', 'USD'];
  constructor(
    private readonly storeId: string | undefined,
    private readonly storePassword: string | undefined,
    private readonly base: string,
  ) {}
  get configured() {
    return Boolean(this.storeId && this.storePassword);
  }

  async createCheckout(i: CheckoutInput): Promise<CheckoutResult> {
    const form = new URLSearchParams({
      store_id: this.storeId ?? '',
      store_passwd: this.storePassword ?? '',
      total_amount: toMajor(i.amount, i.currency),
      currency: i.currency,
      tran_id: i.donationId,
      success_url: i.returnUrl,
      fail_url: i.returnUrl,
      cancel_url: i.cancelUrl,
      ipn_url: i.notifyUrl,
      cus_name: i.donor.name ?? 'Donor',
      cus_email: i.donor.email ?? 'donor@upasona.app',
      cus_phone: i.donor.phone ?? '01700000000',
      cus_add1: 'N/A',
      cus_city: 'N/A',
      cus_country: 'Bangladesh',
      shipping_method: 'NO',
      num_of_item: '1',
      product_name: i.description.slice(0, 100),
      product_category: 'Donation',
      product_profile: 'non-physical-goods',
      value_a: i.donationId,
    });
    const res = await fetch(`${this.base}/gwprocess/v4/api.php`, { method: 'POST', body: form, signal: AbortSignal.timeout(20_000) });
    const body = await json<{ status: string; GatewayPageURL?: string; sessionkey?: string; failedreason?: string }>(res, 'SSLCommerz session');
    if (body.status !== 'SUCCESS' || !body.GatewayPageURL) throw new Error(`SSLCommerz session failed: ${body.failedreason ?? body.status}`);
    return { gatewayRef: i.donationId, redirectUrl: body.GatewayPageURL, clientData: { sessionKey: body.sessionkey } };
  }

  /** The only trusted source: the validation API for a val_id. */
  private async validate(valId: string, tranId?: string): Promise<GatewayEvent> {
    const url = `${this.base}/validator/api/validationserverAPI.php?${new URLSearchParams({ val_id: valId, store_id: this.storeId ?? '', store_passwd: this.storePassword ?? '', format: 'json' })}`;
    const v = await json<{ status: string; tran_id: string; amount: string; currency_type?: string; currency?: string; bank_tran_id?: string }>(await fetch(url, { signal: AbortSignal.timeout(20_000) }), 'SSLCommerz validation');
    const ok = v.status === 'VALID' || v.status === 'VALIDATED';
    if (tranId && v.tran_id && v.tran_id !== tranId) throw new InvalidSignatureError('Transaction id mismatch');
    const currency = v.currency_type ?? v.currency ?? 'BDT';
    return { eventId: `val:${valId}`, type: 'validation', status: ok ? 'succeeded' : 'failed', gatewayRef: v.tran_id, donationId: v.tran_id, paymentId: v.bank_tran_id, amount: toMinor(v.amount, currency), currency, raw: { status: v.status } };
  }

  async handleWebhook(req: WebhookRequest): Promise<GatewayEvent | null> {
    const b = (req.body ?? {}) as Record<string, string>;
    if (b.status === 'FAILED' || b.status === 'CANCELLED') return { eventId: `ipn:${b.tran_id}:${b.status}`, type: 'ipn', status: b.status === 'FAILED' ? 'failed' : 'cancelled', gatewayRef: b.tran_id, raw: { status: b.status } };
    if (!b.val_id) return null;
    return this.validate(b.val_id, b.tran_id);
  }

  async handleReturn(p: Record<string, string>): Promise<GatewayEvent | null> {
    if (p.val_id) return this.validate(p.val_id, p.tran_id);
    if (p.status === 'FAILED' || p.status === 'CANCELLED') return { eventId: `ret:${p.tran_id}:${p.status}`, type: 'return', status: p.status === 'FAILED' ? 'failed' : 'cancelled', gatewayRef: p.tran_id, raw: null };
    return null;
  }

  async query(d: { id: string }): Promise<GatewayEvent | null> {
    const url = `${this.base}/validator/api/merchantTransIDvalidationAPI.php?${new URLSearchParams({ tran_id: d.id, store_id: this.storeId ?? '', store_passwd: this.storePassword ?? '', format: 'json' })}`;
    const r = await json<{ element?: { val_id: string; status: string }[] }>(await fetch(url, { signal: AbortSignal.timeout(20_000) }), 'SSLCommerz query');
    const valid = r.element?.find((e) => e.status === 'VALID' || e.status === 'VALIDATED');
    return valid ? this.validate(valid.val_id, d.id) : null;
  }
}

// ---------------------------------------------------------------- bKash

/** bKash Tokenized Checkout: grant token → create → donor approves → execute (status query as fallback). */
export class BkashGateway implements PaymentGateway {
  readonly name = 'bkash' as const;
  readonly currencies = ['BDT'];
  private token: { value: string; expiresAt: number } | null = null;
  private readonly logger = new Logger('BkashGateway');
  constructor(
    private readonly creds: { appKey?: string; appSecret?: string; username?: string; password?: string },
    private readonly base: string,
  ) {}
  get configured() {
    return Boolean(this.creds.appKey && this.creds.appSecret && this.creds.username && this.creds.password);
  }

  private async idToken() {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const res = await fetch(`${this.base}/tokenized/checkout/token/grant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', username: this.creds.username ?? '', password: this.creds.password ?? '' },
      body: JSON.stringify({ app_key: this.creds.appKey, app_secret: this.creds.appSecret }),
      signal: AbortSignal.timeout(20_000),
    });
    const t = await json<{ id_token: string; expires_in: number }>(res, 'bKash token');
    this.token = { value: t.id_token, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000 };
    return t.id_token;
  }

  private async call<T>(path: string, body: unknown) {
    const res = await fetch(`${this.base}/tokenized/checkout${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: await this.idToken(), 'X-App-Key': this.creds.appKey ?? '' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    return json<T>(res, `bKash ${path}`);
  }

  async createCheckout(i: CheckoutInput): Promise<CheckoutResult> {
    const r = await this.call<{ paymentID: string; bkashURL: string; statusCode: string; statusMessage: string }>('/create', {
      mode: '0011',
      payerReference: i.donor.phone ?? i.donationId.slice(0, 8),
      callbackURL: i.returnUrl,
      amount: toMajor(i.amount, i.currency),
      currency: 'BDT',
      intent: 'sale',
      merchantInvoiceNumber: i.donationId.replaceAll('-', '').slice(0, 30),
    });
    if (r.statusCode !== '0000') throw new Error(`bKash create failed: ${r.statusMessage}`);
    return { gatewayRef: r.paymentID, redirectUrl: r.bkashURL };
  }

  private event(r: { paymentID: string; trxID?: string; transactionStatus?: string; amount?: string; currency?: string }, type: string): GatewayEvent {
    const status: GatewayEvent['status'] = r.transactionStatus === 'Completed' ? 'succeeded' : r.transactionStatus === 'Initiated' ? 'pending' : 'failed';
    return { eventId: `${type}:${r.paymentID}:${r.transactionStatus}`, type, status, gatewayRef: r.paymentID, paymentId: r.trxID, amount: r.amount ? toMinor(r.amount, 'BDT') : undefined, currency: r.currency ?? 'BDT', raw: { status: r.transactionStatus } };
  }

  /** Callback: `?paymentID=…&status=success|failure|cancel`. Only "success" is executed. */
  async handleReturn(p: Record<string, string>, d: { gatewayRef: string | null }): Promise<GatewayEvent | null> {
    if (!p.paymentID || p.paymentID !== d.gatewayRef) throw new InvalidSignatureError('Unknown payment');
    if (p.status === 'cancel' || p.status === 'failure') return { eventId: `ret:${p.paymentID}:${p.status}`, type: 'callback', status: p.status === 'cancel' ? 'cancelled' : 'failed', gatewayRef: p.paymentID, raw: null };
    try {
      return this.event(await this.call('/execute', { paymentID: p.paymentID }), 'execute');
    } catch (error) {
      // Execute can time out after succeeding; the status query is authoritative.
      this.logger.warn(`bKash execute: ${(error as Error).message}; querying status`);
      return this.query({ gatewayRef: p.paymentID });
    }
  }

  async query(d: { gatewayRef: string | null }): Promise<GatewayEvent | null> {
    if (!d.gatewayRef) return null;
    return this.event(await this.call('/payment/status', { paymentID: d.gatewayRef }), 'query');
  }
}
