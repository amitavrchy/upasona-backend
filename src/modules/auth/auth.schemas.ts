import { z } from 'zod';

const email = z.email().trim().toLowerCase().max(254);
const phone = z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'phone must be in E.164 format, e.g. +8801XXXXXXXXX');

export const otpRequestSchema = z.discriminatedUnion('channel', [
  z.object({ channel: z.literal('email'), destination: email }),
  z.object({ channel: z.literal('sms'), destination: phone }),
]);
export type OtpRequest = z.infer<typeof otpRequestSchema>;

export const otpVerifySchema = z.discriminatedUnion('channel', [
  z.object({ channel: z.literal('email'), destination: email, code: z.string().regex(/^\d{6}$/), name: z.string().trim().max(100).optional() }),
  z.object({ channel: z.literal('sms'), destination: phone, code: z.string().regex(/^\d{6}$/), name: z.string().trim().max(100).optional() }),
]);
export type OtpVerify = z.infer<typeof otpVerifySchema>;

export const socialSchema = z.object({
  idToken: z.string().min(20).max(8192),
  name: z.string().trim().max(100).optional(),
});
export type SocialSignIn = z.infer<typeof socialSchema>;

export const refreshSchema = z.object({ refreshToken: z.string().min(10).max(1024) });
