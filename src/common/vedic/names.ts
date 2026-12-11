import type { LocalizedText } from '../localized.js';

const t = (en: string, bn: string, deva: string): LocalizedText => ({ bn, en, hi: deva, sa: deva });

/** Tithi names 1..30 (1–15 Shukla paksha ending in Purnima, 16–30 Krishna paksha ending in Amavasya). */
const TITHI_BASE: LocalizedText[] = [
  t('Pratipada', 'প্রতিপদ', 'प्रतिपदा'),
  t('Dwitiya', 'দ্বিতীয়া', 'द्वितीया'),
  t('Tritiya', 'তৃতীয়া', 'तृतीया'),
  t('Chaturthi', 'চতুর্থী', 'चतुर्थी'),
  t('Panchami', 'পঞ্চমী', 'पञ्चमी'),
  t('Shashthi', 'ষষ্ঠী', 'षष्ठी'),
  t('Saptami', 'সপ্তমী', 'सप्तमी'),
  t('Ashtami', 'অষ্টমী', 'अष्टमी'),
  t('Navami', 'নবমী', 'नवमी'),
  t('Dashami', 'দশমী', 'दशमी'),
  t('Ekadashi', 'একাদশী', 'एकादशी'),
  t('Dwadashi', 'দ্বাদশী', 'द्वादशी'),
  t('Trayodashi', 'ত্রয়োদশী', 'त्रयोदशी'),
  t('Chaturdashi', 'চতুর্দশী', 'चतुर्दशी'),
];
const PURNIMA = t('Purnima', 'পূর্ণিমা', 'पूर्णिमा');
const AMAVASYA = t('Amavasya', 'অমাবস্যা', 'अमावस्या');

export function tithiName(n: number): LocalizedText {
  if (n === 15) return PURNIMA;
  if (n === 30) return AMAVASYA;
  return TITHI_BASE[(n - 1) % 15];
}

export const PAKSHA: Record<'shukla' | 'krishna', LocalizedText> = {
  shukla: t('Shukla paksha', 'শুক্লপক্ষ', 'शुक्ल पक्ष'),
  krishna: t('Krishna paksha', 'কৃষ্ণপক্ষ', 'कृष्ण पक्ष'),
};

export const NAKSHATRAS: LocalizedText[] = [
  t('Ashwini', 'অশ্বিনী', 'अश्विनी'),
  t('Bharani', 'ভরণী', 'भरणी'),
  t('Krittika', 'কৃত্তিকা', 'कृत्तिका'),
  t('Rohini', 'রোহিণী', 'रोहिणी'),
  t('Mrigashira', 'মৃগশিরা', 'मृगशिरा'),
  t('Ardra', 'আর্দ্রা', 'आर्द्रा'),
  t('Punarvasu', 'পুনর্বসু', 'पुनर्वसु'),
  t('Pushya', 'পুষ্যা', 'पुष्य'),
  t('Ashlesha', 'অশ্লেষা', 'आश्लेषा'),
  t('Magha', 'মঘা', 'मघा'),
  t('Purva Phalguni', 'পূর্বফাল্গুনী', 'पूर्वाफाल्गुनी'),
  t('Uttara Phalguni', 'উত্তরফাল্গুনী', 'उत्तराफाल्गुनी'),
  t('Hasta', 'হস্তা', 'हस्त'),
  t('Chitra', 'চিত্রা', 'चित्रा'),
  t('Swati', 'স্বাতী', 'स्वाती'),
  t('Vishakha', 'বিশাখা', 'विशाखा'),
  t('Anuradha', 'অনুরাধা', 'अनुराधा'),
  t('Jyeshtha', 'জ্যেষ্ঠা', 'ज्येष्ठा'),
  t('Mula', 'মূলা', 'मूल'),
  t('Purva Ashadha', 'পূর্বাষাঢ়া', 'पूर्वाषाढा'),
  t('Uttara Ashadha', 'উত্তরাষাঢ়া', 'उत्तराषाढा'),
  t('Shravana', 'শ্রবণা', 'श्रवण'),
  t('Dhanishta', 'ধনিষ্ঠা', 'धनिष्ठा'),
  t('Shatabhisha', 'শতভিষা', 'शतभिषा'),
  t('Purva Bhadrapada', 'পূর্বভাদ্রপদ', 'पूर्वाभाद्रपदा'),
  t('Uttara Bhadrapada', 'উত্তরভাদ্রপদ', 'उत्तराभाद्रपदा'),
  t('Revati', 'রেবতী', 'रेवती'),
];

export const RASHIS: LocalizedText[] = [
  t('Mesha', 'মেষ', 'मेष'),
  t('Vrishabha', 'বৃষ', 'वृषभ'),
  t('Mithuna', 'মিথুন', 'मिथुन'),
  t('Karka', 'কর্কট', 'कर्क'),
  t('Simha', 'সিংহ', 'सिंह'),
  t('Kanya', 'কন্যা', 'कन्या'),
  t('Tula', 'তুলা', 'तुला'),
  t('Vrishchika', 'বৃশ্চিক', 'वृश्चिक'),
  t('Dhanu', 'ধনু', 'धनु'),
  t('Makara', 'মকর', 'मकर'),
  t('Kumbha', 'কুম্ভ', 'कुम्भ'),
  t('Meena', 'মীন', 'मीन'),
];

export const SPECIAL_DAYS = ['ekadashi', 'purnima', 'amavasya'] as const;
export type SpecialDay = (typeof SPECIAL_DAYS)[number];
export const SPECIAL_DAY_NAMES: Record<SpecialDay, LocalizedText> = {
  ekadashi: t('Ekadashi', 'একাদশী', 'एकादशी'),
  purnima: PURNIMA,
  amavasya: AMAVASYA,
};
