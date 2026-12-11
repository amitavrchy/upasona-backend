import { AshtangaModule } from './modules/ashtanga/ashtanga.module.js';
import { PranayamModule } from './modules/pranayam/pranayam.module.js';
import { UpasonaModule } from './modules/upasona/upasona.module.js';

/** Product feature modules (each owns its schema, admin CRUD, public API, sync and privacy hooks). */
export const FEATURE_MODULES = [UpasonaModule, PranayamModule, AshtangaModule];
