# EBI — Egyptian Bureau of Investigation

**EBI** (**Egyptian Bureau of Investigation**) is an Egyptian Arabic (`العامية المصرية`, RTL) multiplayer social deduction & mystery investigation game. Unlike traditional Mafia/Werewolf games where one friend is secretly the killer, **in EBI the culprit is an AI character, not a player** — everyone teams up to interrogate AI suspects, inspect staged clues, debate theories, spend risky hints, vote on the real culprit, and compete on the speed-and-accuracy leaderboard.

**Live App:** [https://ebi-game-cyi2.vercel.app/](https://ebi-game-cyi2.vercel.app/)

---

## Screenshots

| Home & SVG Avatar Builder | Room Lobby & Difficulty Scaling |
| :---: | :---: |
| ![EBI Home & Avatar Builder](docs/screenshots/01-home.png) | ![EBI Room Lobby](docs/screenshots/02-room-lobby.png) |

| Case Briefing & Suspects Lineup | Interrogation, Clues & 3-Tier Hints |
| :---: | :---: |
| ![EBI Case Briefing](docs/screenshots/03-case-briefing.png) | ![EBI Interrogation Room](docs/screenshots/04-interrogation.png) |

---

## Key Features

- **Multiplayer Rooms & Single-Phone Pass-and-Play:**
  - **Online Rooms:** 6-letter room codes (`ABCDEF`) supporting up to **12 players** per room, backed by persistent cross-instance storage (`ebi_rooms` in Supabase Postgres / optional Upstash Redis) and live **Supabase Realtime** Broadcast + Presence (with automatic local fallback polling).
  - **Single-Phone Mode:** Local table pass-and-play with individual player avatars, turn handoffs, and privacy-covered voting.
- **Procedural SVG Avatar Builder:**
  - Customizable Egyptian-styled SVG avatars (`faceShape`, `skinTone`, `hairStyle` / `hijab`, `eyeStyle`, accessories including glasses & tarboosh, background color) plus reactive facial expressions (`neutral`, `confident`, `nervous`, `shocked`).
- **Auto-Scaling Complexity (3 to 12 Suspects):**
  - Scaling suspect count (`3–12`) dynamically scales clues, hidden contradictions, red herrings, and deduction depth.
- **Three Case Modes + 24 Offline Backup Cases:**
  - **AI Fictional Cases:** Original Egyptian settings (`قهوة بلدي`, `فرح شعبي`, `يخت في مارينا`, `عزبة في الصعيد`, `شقة في وسط البلد`).
  - **Old Real Closed Cases:** Drawn directly from the verified historical archive (`data/cases.json`) with fictionalized character names, caveat filtering, and real citations on reveal.
  - **Inspired-by-Real Cases:** Uses real forensic/criminal trick taxonomy with 100% original characters, victims, and events.
  - **24 Handcrafted Egyptian Fallback Cases:** Non-repeating session cycling across all 24 full scenarios when offline or when free-tier AI quotas/limits trigger.
- **Interactive Investigation Flow:**
  - Turn-based suspect interrogation (AI or scripted offline mode), round-unlocked clues (`1 → 2 → 3`), timed **Discussion Room** with append-only theories, **3-tier story hints** with upfront story consequences, secret **Voting**, a **4-stage Staged Reveal** (Culprit → Clues → Timeline → Mistakes & Leaderboard), and an HTML5 Canvas PNG **Share Card** (`1080×1350`).

---

## Tech Stack

- **Framework:** Next.js 15 (App Router) + React 19 + TypeScript
- **Styling:** Tailwind CSS v4 (RTL Arabic layout with `Cairo` & `IBM Plex Mono`)
- **Database & Realtime:** Supabase Realtime + Supabase Postgres (`ebi_rooms`, schema in `supabase/schema.sql`) + optional Upstash Redis
- **AI Providers:** Google Gemini REST API & Groq REST API (strictly server-side)
- **Testing & Quality:** Vitest (**20 test files, 104 unit/integration tests**), TypeScript (`tsc --noEmit`), ESLint, and Playwright E2E

---

## Security & Architecture

- **Server Vault Solution Isolation:** Generated cases are encrypted server-side into sealed `AES-256-GCM` envelopes (`ebi_cs_...`) using a dedicated `EBI_SESSION_SECRET`. Browsers only receive scrubbed case data (`sanitizeCaseForClient`) with zero `solution`, `culpritId`, `isCulprit`, `telltaleFlaw`, or `secret` fields until voting closes.
- **Signed Host & Player Session Tokens:** Room creation, joining, host actions, voting, reveals, hints, and interrogation endpoints validate HMAC-SHA256 tokens (`ebi_rt_...` and `ebi_rv_...`) derived strictly from `EBI_SESSION_SECRET` (minimum `32` characters required in production; fails closed with HTTP `503` if misconfigured).
- **Append-Only Concurrent Theory Sync:** Discussion theories carry unique `id` and `timestamp` fields, persist atomically via server-side per-room locking (`action: 'append_theory'`), and merge by `id` across clients to prevent last-write-wins overwrites.
- **AI Text Sanitizer & Validator:** Rejects CJK/Cyrillic characters, mixed Arabic+Latin tokens (such as `"شoukry"` or `"الشamy"`), stray mid-word dots (`"الس.وهاجي"`), placeholder character labels, and duplicate suspect motives/personalities while explicitly preserving standalone recognized brand names (`Rolex`, `Mac`, etc.).
- **Rate Limiting & Provider Failover:** Per-IP endpoint rate limiting, fast `20s` per-attempt timeouts with multi-model Gemini failover → Groq failover → automatic 24-case offline fallback.
- **HTTP Security Headers:** `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and `Cache-Control: no-store` on sensitive API responses.

---

## Local Development

1. **Install dependencies:**

   ```bash
   npm install
   ```

2. **Configure environment variables:**

   Copy `.env.example` to `.env.local`:

   ```bash
   cp .env.example .env.local
   ```

3. **(Optional) Enable persistent Supabase room storage:**

   Run `supabase/schema.sql` once in the **Supabase Dashboard → SQL Editor** to create `public.ebi_rooms` (and apply the idempotent `duel_private jsonb null` column migration for 1vs1 Duel persistence):

   ```sql
   alter table public.ebi_rooms add column if not exists duel_private jsonb null;
   ```

4. **Start dev server & run checks:**

   ```bash
   npm run dev
   npm test          # 20 test files, 104 tests
   npx tsc --noEmit
   npm run lint
   npm run build
   ```

---

## Environment Variables

| Variable | Description | Required in Production |
| :--- | :--- | :--- |
| `EBI_SESSION_SECRET` | Long random secret string (`>= 32` chars) for HMAC tokens & AES case vault sealing | **Yes** |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL for Realtime + `ebi_rooms` persistence | Recommended for online rooms |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon public key | Recommended for online rooms |
| `SUPABASE_SERVICE_ROLE_KEY` | Optional server-only key for `ebi_rooms` DB access | Optional |
| `LLM_PROVIDER` | Primary AI provider (`gemini` or `groq`) | Optional (defaults to `gemini`) |
| `GEMINI_API_KEY` | Server-side Google Gemini API key | Optional (offline fallback if unset) |
| `GEMINI_MODEL` | Preferred Gemini model name | Optional |
| `GROQ_API_KEY` | Server-side Groq API key (primary or automatic failover) | Optional |
| `GROQ_MODEL` | Preferred Groq model name | Optional |

---

## بالعربي — عن لعبة EBI

**EBI (مكتب التحقيقات المصري)** هي لعبة تحقيق جماعية بالعامية المصرية لقعدات الصحاب أونلاين أو على موبايل واحد. على عكس ألعاب المافيا التقليدية، **الجاني هنا شخصية ذكاء اصطناعي مش لاعب منكم** — الفريق كله بيتعاون لاستجواب المشتبه فيهم، فحص الأدلة على مراحل، كتابة النظريات في غرفة النقاش، طلب تلميحات بتمن، التصويت السري، وكشف الحقيقة على 4 مراحل مع لوحة النقاط وكارت مشاركة للنتيجة.

- **الرابط الحي:** [https://ebi-game-cyi2.vercel.app/](https://ebi-game-cyi2.vercel.app/)
- **أهم الإمكانيات:** غرف بكود 6 حروف (حتى **12 لاعب**)، مصمم أفاتار SVG بتعبيرات متفاعلة، صعوبة متدرجة من **3 لـ 12 مشتبه فيه**، 3 أنماط قضايا (خيالية بالـ AI، مستوحاة من حيل حقيقية، وقضايا حقيقية قديمة موثقة) بالإضافة إلى **24 قضية مصرية احتياطية** مكتوبة يدوياً.
- **الأمان والبنية:** الحل والجاني محفوظين بالكامل في الـ Server Vault بالتشفير، توكنات موقعة بمفتاح `EBI_SESSION_SECRET` (بطول 32 حرف على الأقل في الإنتاج)، مزامنة نظريات بنظام Append لمنع ضياع التعديلات المتزامنة، وفلتر لتنقية نصوص الـ AI، مع تغطية اختبارات شاملة (**20 ملف، 104 اختبار Vitest** + اختبارات Playwright).
