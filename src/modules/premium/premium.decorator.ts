import { SetMetadata, UseInterceptors, applyDecorators } from '@nestjs/common';
import { PremiumInterceptor } from './premium.interceptor.js';

export const PREMIUM_FEATURE = 'upasona:premium-feature';

/** Premium feature keys (admins choose which of them need premium in the `premium.features` setting). */
export type PremiumFeatureKey = 'panjika' | 'temples' | 'chatbot' | 'sanskrit' | 'audio' | 'videos' | 'library' | 'scripture' | 'quiz' | 'names' | 'kids' | 'pandits';

/**
 * The routes of a feature that may be premium-only. When the feature is in the `premium.features`
 * setting, callers without premium get 403 `premium_required` (signed-out callers too). Put it on
 * a controller, and `@PremiumOpen()` on a route of it that stays open (e.g. verifying a certificate).
 */
export const PremiumFeature = (feature: PremiumFeatureKey) => applyDecorators(SetMetadata(PREMIUM_FEATURE, feature), UseInterceptors(PremiumInterceptor));

/** A route of a premium feature's controller that anyone may call. */
export const PremiumOpen = () => SetMetadata(PREMIUM_FEATURE, null);
