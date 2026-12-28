import { AnalyticsModule } from './modules/analytics/analytics.module.js';
import { DonationsModule } from './modules/donations/donations.module.js';
import { MembershipModule } from './modules/membership/membership.module.js';
import { EventsModule } from './modules/events/events.module.js';
import { ForumModule } from './modules/forum/forum.module.js';
import { PanditsModule } from './modules/pandits/pandits.module.js';
import { TemplesModule } from './modules/temples/temples.module.js';
import { AudioModule } from './modules/audio/audio.module.js';
import { ChatbotModule } from './modules/chatbot/chatbot.module.js';
import { AshtangaModule } from './modules/ashtanga/ashtanga.module.js';
import { DailyModule } from './modules/daily/daily.module.js';
import { GamificationModule } from './modules/gamification/gamification.module.js';
import { KidsModule } from './modules/kids/kids.module.js';
import { LibraryModule } from './modules/library/library.module.js';
import { NamesModule } from './modules/names/names.module.js';
import { PanjikaModule } from './modules/panjika/panjika.module.js';
import { PranayamModule } from './modules/pranayam/pranayam.module.js';
import { QuizModule } from './modules/quiz/quiz.module.js';
import { SanskritModule } from './modules/sanskrit/sanskrit.module.js';
import { ScriptureModule } from './modules/scripture/scripture.module.js';
import { UpasonaModule } from './modules/upasona/upasona.module.js';
import { VideosModule } from './modules/videos/videos.module.js';
import { MessagingModule } from './modules/messaging/messaging.module.js';
import { PremiumModule } from './modules/premium/premium.module.js';
import { FundsModule } from './modules/funds/funds.module.js';
import { SongothonModule } from './modules/songothon/songothon.module.js';
import { ConductModule } from './modules/conduct/conduct.module.js';

/** Product feature modules (each owns its schema, admin CRUD, public API, sync and privacy hooks). */
export const FEATURE_MODULES = [
  GamificationModule,
  UpasonaModule,
  PranayamModule,
  AshtangaModule,
  ScriptureModule,
  DailyModule,
  ConductModule,
  LibraryModule,
  SanskritModule,
  QuizModule,
  PanjikaModule,
  AudioModule,
  NamesModule,
  KidsModule,
  ChatbotModule,
  TemplesModule,
  PanditsModule,
  DonationsModule,
  MembershipModule,
  PremiumModule,
  MessagingModule,
  EventsModule,
  SongothonModule,
  FundsModule,
  ForumModule,
  VideosModule,
  AnalyticsModule,
];
