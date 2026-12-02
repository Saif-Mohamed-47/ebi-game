# EBI — Egyptian Bureau of Investigation

**EBI** (**Egyptian Bureau of Investigation**) is an Egyptian Arabic (`العامية المصرية`, RTL) AI-powered mystery & social deduction web game designed for friend hangouts (`قعدات الصحاب`).

## What Does "EBI" Mean?

**EBI** stands for **Egyptian Bureau of Investigation** — a fictional Egyptian investigative agency created for group play. Unlike classic social deduction games where one friend is secretly the traitor, **in EBI the culprit is an AI character, not a player**. Every friend at the table (or across phones) teams up to interrogate AI suspects, inspect gradual clues, debate theories, take risky story hints, vote on the culprit, and compete on the final leaderboard.

---

## Screenshots

| Home & SVG Avatar Builder | Room Lobby & Difficulty Scaling |
| :---: | :---: |
| ![EBI Home & Avatar Builder](docs/screenshots/01-home.png) | ![EBI Room Lobby](docs/screenshots/02-room-lobby.png) |

| Case Briefing & Suspects Lineup | Interrogation, Clues & 3-Tier Hints |
| :---: | :---: |
| ![EBI Case Briefing](docs/screenshots/03-case-briefing.png) | ![EBI Interrogation Room](docs/screenshots/04-interrogation.png) |

---

## Core Gameplay & Features

- **Play From One Phone or Across Devices:**
  - **Online Rooms:** 4-letter room codes synced via **Supabase Realtime** (Broadcast & Presence), with a local-dev `BroadcastChannel` + `/api/rooms` fallback for multi-tab/multi-browser testing without keys.
  - **Single-Phone Mode (`وضع موبايل واحد على الترابيزة`):** Pass-and-play support on one device with per-player avatars, turn prompts, and secret voting cover screens.
- **Procedural SVG Avatar Builder:**
  - Component-based SVG avatars (face shape, skin tone, hair/hijab, eyes, accessories including glasses and tarboosh, background colors) saved strictly on the player's own device (`localStorage`) — no photo uploads and no personal data stored.
  - Dynamic facial expressions (`neutral`, `confident`, `nervous`, `shocked`) react during accusations and reveals, and appear inside the shareable result PNG.
- **Auto-Scaling Difficulty (3 to 12 Suspects):**
  - Increasing the suspect count automatically scales clue count, hidden contradictions, red herrings, and multi-step deduction depth (`src/lib/difficulty.ts`).
- **Three Case Modes + Verification Pipeline:**
  - **Fictional Egyptian Cases:** AI-generated mysteries set in Egyptian locations (`قهوة بلدي`, `فرح شعبي`, `يخت في مارينا`, `عزبة في الصعيد`, `شقة في وسط البلد`).
  - **Old Real Closed Cases (`data/cases.json`):** Loaded directly from the verified archive (`18` historical records: `5` Egyptian, `13` international) with fictionalized names, source citations at reveal, and caveat gating (`src/config/cases-config.ts` currently enables `8` non-caveat cases and disables `10` caveat cases for review). The AI never invents historical facts from memory.
  - **Inspired-by-Real Cases:** Built from the `11`-trick taxonomy in `data/cases.json` with completely original fictional characters, locations, and events.
  - **Independent AI Verification:** Generated cases are checked by a separate AI verifier call (`verifyCaseWithAi`) that sees only the suspects and clues (without the solution) and triggers regeneration if the culprit is ambiguous or contradictory.
- **5 Handcrafted Offline Fallback Cases:**
  - Ready-to-play Egyptian cases (`src/data/fallback-cases.ts`) if no LLM key is configured or if free-tier quotas/verification fail.
- **Turn-Based Interrogation:**
  - Players take turns asking one question per turn; innocent suspects tell the truth about case facts while the culprit defends their cover and slips on subtle details without breaking character.
- **Gradual Clues, Timed Discussion & 3-Tier Story Hints:**
  - Clues unlock progressively across rounds (`1` → `2` → `3`), with a timed discussion room where each player writes and defends their theory alongside guided questions.
  - 3-tier hints preview their exact in-story cost before confirmation (suspect hires a lawyer and refuses a turn, secondary clue goes cold, press leak, discussion time cut, room point deduction, or temporary vote block).
- **Staged Reveal, Leaderboard & Shareable Result Image:**
  - 4-stage reveal (Culprit → Clues → Timeline → Mistakes & Leaderboard) with base points (`+10` for correct vote), speed bonuses (`+5`, `+3`, `+1` for the fastest 3 correct voters), hint penalty deductions, and an HTML5 Canvas PNG result card (`1080×1350`) with player avatars and the replayable case `seed`.

---

## Tech Stack

- **Framework:** Next.js 15 (App Router) + React 19 + TypeScript
- **Styling:** Tailwind CSS v4 (RTL Arabic layout with `Cairo` & `IBM Plex Mono`)
- **Realtime:** Supabase Realtime (`@supabase/supabase-js`)
- **AI Providers:** Gemini REST API or Groq REST API (server-side API routes only; keys stored in `.env`)
- **Testing:** Vitest (`29` unit tests across `5` test files)
- **Hosting Target:** Vercel Hobby (`ebi-game.vercel.app`) — stateless API routes only, no long-running custom server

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

Optional keys in `.env.local`:
- `NEXT_PUBLIC_SUPABASE_URL` & `NEXT_PUBLIC_SUPABASE_ANON_KEY`: enables cross-device Supabase Realtime rooms. (Leave blank for local single-phone or local multi-window dev sync.)
- `GEMINI_API_KEY` or `GROQ_API_KEY` (with `LLM_PROVIDER=gemini` or `groq`): enables live AI case generation, verification, interrogation, and hints. (Leave blank to run with the `5` built-in offline cases and scripted responders.)

3. **Run the development server:**

```bash
npm run dev
```

Open `http://localhost:3000`.

4. **Run tests, type-checking, lint, and production build:**

```bash
npm test
npx tsc --noEmit
npm run lint
npm run build
```

---

## Deploying to GitHub & Vercel (`ebi-game.vercel.app`)

1. **Create a free Supabase project (for cross-device online rooms):**
   - Go to [supabase.com](https://supabase.com) and create a new free project.
   - Open **Project Settings → API** and copy the **Project URL** (`NEXT_PUBLIC_SUPABASE_URL`) and **anon public key** (`NEXT_PUBLIC_SUPABASE_ANON_KEY`).
   - No SQL tables are required because **EBI** uses Supabase Realtime Broadcast & Presence channels.
2. **Push the repository to GitHub as `ebi-game`:**
   - Ensure `.env.local` is never committed (it is ignored by `.gitignore`).
3. **Import into Vercel (Hobby Plan):**
   - Go to [vercel.com/new](https://vercel.com/new), import the `ebi-game` GitHub repository, and keep the default **Next.js** framework preset.
   - Under **Environment Variables**, add:
     - `NEXT_PUBLIC_SUPABASE_URL`
     - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
     - `LLM_PROVIDER` (`gemini` or `groq`)
     - `GEMINI_API_KEY` (and optional `GEMINI_MODEL`, e.g., `gemini-3-flash-preview` or `gemini-2.5-flash`)
     - `GROQ_API_KEY` (optional backup or primary when `LLM_PROVIDER=groq`)
     - `NEXT_PUBLIC_APP_URL` (`https://ebi-game.vercel.app`)
   - Click **Deploy**.
   - In Vercel **Project Settings → Domains**, assign or verify `ebi-game.vercel.app` (if available on your Vercel account).
