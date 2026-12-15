# Feature gap audit (2026-12-13)

Each user feature (F1-F16) compared with `docs/api.md`, `docs/openapi.json` and the module code. "Covered" means the routes the web and mobile clients need already exist.

| # | Feature | Status | Notes / gap |
|---|---|---|---|
| F1 | Daily upasona | Covered | today, schedule, my-schedule (35-day offline timetable), logs, skip, history, stats, summary, benefit cards, `/upasona/settings` (per-slot enable, offset, window, sound, pre-reminder, snooze, missed nudge); synced as `upasona_logs` and `upasona_settings`. **Gap:** no per-weekday selection for alarms. Fixed in P1.4 (`days` on each slot). |
| F2 | Pranayama | Covered | types, safety acknowledgements (428 for strong types), sessions, history, stats; synced. |
| F3 | Ashtanga | Covered | limbs, day checklist, timers, radar, counters, encrypted journal, daily prompt; synced. |
| F4 | Gita / Upanishad | Covered | texts, chapters (all verses of a chapter in one call), verse, search, plans, enrollments, bookmarks, notes, reads, progress; synced. |
| F5 | Sanskrit | Covered | courses, lessons, 5 exercise types, tests, SRS, word of the day, recordings upload, certificates (user list carries a signed `downloadUrl` for the PDF; public verify by code). |
| F6 | Daily mantra / motivation | Covered | `/daily/today`, `/daily/widget`. |
| F7 | PDF library | Covered | categories, books, detail with signed `pdfUrl` and `downloadUrl` (offline download), in-book search, position, bookmarks, recent; synced. |
| F8 | Panjika | Covered | day, range (max 62 days per call, enough for offline months), month, location, upcoming (max 366 days), festivals, settings, festival subscriptions. |
| F9 | Bhajan / kirtan | Covered | albums, tracks, popular, `POST /audio/offline-manifest`, plays, favorites, playlists; synced. |
| F10 | Chatbot | Covered | SSE/JSON ask with citations, conversations, feedback, flag. |
| F11 | Baby names | Covered | filters (letter, gender, nakshatra, rashi), meta, share links, favorites. |
| F12 | Quiz + gamification | Covered | categories, topics, daily, start/submit, history, XP, badges, leaderboards (quiz and Sanskrit only). |
| F13 | Kids | Covered | stories, story quiz, parental gate (challenge, PIN), progress, settings. |
| F14 | Community | Covered | temples (nearby, map, submissions), pandits (availability, bookings, reviews), donations (transaction IDs checked by staff, receipts), events (RSVP, ICS), forum. |
| F15 | Admin panel / media | **Gap** | No video content type for a video library (talks, guided practice). Added in P1.2 (`/videos`, `/admin/videos`). |
| F16 | Extras (Hindi, offline, dark mode, sync) | Mostly covered | Locale resolution accepts `hi` (`?lang=`, Accept-Language, saved user locale); the server message catalog has a full `hi` section. P1.3 adds a test that `hi` (and `en`) carry every `bn` key and e2e tests for `Accept-Language: hi`. Offline: see P1.5. Dark mode is client-only. |

## Offline mode (P1.5 check)
- Audio: `POST /audio/offline-manifest` returns signed URLs and sizes for chosen tracks.
- Library: book detail returns `downloadUrl` (signed, `Content-Disposition: attachment`); `POST /library/offline-manifest` (added in P1.5) re-signs URLs for saved books and returns `version`/`updatedAt` so apps can refresh outdated copies.
- Scripture: a whole chapter comes from one call, and `GET /scripture/texts/{slug}/offline` (added in P1.5) returns the whole text (chapters, verses, commentaries, audio URLs) with an `updatedAt` stamp.
- Panjika: `GET /panjika/range` (62 days per call) and `GET /panjika/upcoming` (366 days of events).
- Upasona: `GET /upasona/my-schedule` returns a 35-day timetable for local alarms.
- User data: `GET/POST /sync` for every user domain listed in `modules/sync`.

## Out of scope (refused by design)
Puran, puja vidhi, vrata katha, Jyotish/rashifal/kundali, japa counter, Shraddha/Tarpan/Antyeshti.
