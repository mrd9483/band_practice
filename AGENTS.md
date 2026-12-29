# Band Practice (drum timing and singing pitch trainer)

Called Drum Practice until 5.1. The Neon project and the browser storage keys keep their old names on purpose: renaming the keys would lose saved data. The repository and live address were `drum_practice` until December 27, 2026; the old address no longer works.

Vite + TypeScript app: MIDI / piezo trigger box / Space input, notated patterns of 1 to 4 measures with accents, timing and intensity scoring, charts, history with cloud sync.

- Live: https://mrd9483.github.io/band_practice/ (GitHub Pages, deployed by `.github/workflows/pages.yml` on push to `main`; `VITE_BASE=/band_practice/` in `vite.config.ts`).
- Checks: `npm run typecheck` (app + `tsconfig.node.json` for `api/` and `neon.ts`), `npm test`, `npm run build`.

## Pages

- `index.html` (`src/main.ts`) is the drum trainer; `vocals.html` (`src/singing/main.ts`) is Vocals, the singing pitch trainer. Both are build inputs in `vite.config.ts` and share `src/style.css` and the top bar links in `src/ui/topbar.ts`.
- Vocals: `pitch.ts` detects and smooths the pitch, `notes.ts` has scales, spelling and practice rounds. The Five notes tab plays a phrase and has it sung back in time: timing in `phrase.ts`, scrolling graph in `highway.ts`. It has no account, history or API; key, scale, voice, songs and song options are stored in the browser.
- Songs tab (`songView.ts`): UltraStar files, parsed by `ultrastar.ts`, scored by `songRun.ts`, kept as text in local storage by `songStore.ts`. The repository and site are public: never commit real songs, not even as test data; tests use made-up notes. Song notes can be under 200 ms, so songs read raw pitches (median of 3) every 25 ms instead of using `makeTracker`.

## Scoring

- Results shown are graded around the player's own usual timing, the median of the hits (`src/grading.ts`): a constant offset is latency or feel and isn't scored, drift is. The engine and the saved entry stay click-based; views go through `shownEntry` / `entryGrade` in `src/history.ts`, never `entry.percent` directly. `centred` stores the graded results for when the per-hit data is absent (cloud list, old local entries); `fillCentred` in `src/main.ts` fills it in for sessions uploaded before it existed.
- The headline, history, bests and tempo ladder use measures held (`Hold` in `src/grading.ts`), not % perfect: a measure is held when nothing in it was missed and its average is within `offLimit` of the player's own, the same limit the coach uses. The note highlight on the staff is hidden while the metronome is dropped out, since it would give the beat away.
- A hit clearly softer than a second one on the same note is treated as a bounce and becomes the extra. During play nothing judges single hits, because players chase the verdicts: `src/coach.ts` says good / rushing / dragging about every 8 seconds, from the player's own usual timing, and nothing about timing while the metronome is dropped out. Only misses and extras are flagged as they happen. The strip of the last five measures (`Coach.latest`) uses the same rule as the results, and stays neutral without the click.
- The drift line averages two measures (one each side), not a number of hits, so it works alike for every pattern.

## Backend (Neon)

- Project `drum-practice` (`twilight-sky-78285272`), region `aws-us-east-2`, branch `main`; services declared in `neon.ts`; linked via `.neon`.
- Auth: Neon Managed Better Auth, Google and GitHub OAuth with our own OAuth apps (email/password and Neon's shared Google keys are not used). Signing in with the other provider should reach the same user only when both have the same verified email; a different email is a new user id, which `ALLOWED_USER_IDS` must list. Trusted domain: `https://mrd9483.github.io`; localhost allowed.
- API: Neon Function `api/index.ts` (Hono). Verifies the Neon Auth JWT, allows only user ids in `ALLOWED_USER_IDS` (403 otherwise), stores sessions in the `sessions` table and saved patterns in `patterns` (`api/schema.sql`, apply with `npm run db:migrate`). The browser never talks to Postgres; no Data API.
- The `plans` table (lesson plans, removed in 5.0) is unused; its rows are kept on purpose.
- CORS allows the origins in `neon.ts` plus `http://localhost` on any port (Vite moves to the next port when 5173 is taken).
- Client: `src/cloud/` saves sessions locally first, queues them, uploads when signed in.

### Deploying the API

```sh
env -u ALLOWED_USER_IDS neon deploy --env .env.local
```

`env -u` matters: a variable already set in the shell overrides `.env.local`, which once deployed a stale placeholder allowlist and locked the owner out.

## Local env files (gitignored)

- `.env.local`: Neon-managed vars (written by `neon env pull` / `neon deploy`) plus `ALLOWED_USER_IDS`.
- `.env.development.local`: `VITE_NEON_AUTH_URL`, `VITE_API_URL` for `npm run dev`. On GitHub Pages these come from repository variables.

## Known limits

- Sign-in only persists in Chrome / Edge: the auth cookie is on Neon's domain, which Brave and Safari block as third-party. Hosting on Vercel with a same-origin auth proxy would fix that.
- Web MIDI and the trigger box need Chrome / Edge; on Android, Chrome over https.
- Trigger box (`src/trigger/`, UI in `src/ui/triggerPanel.ts`): the piezo Nano from `hardware/` over USB, input kind `trigger` with its own latency calibration. The app plays the metronome and the box's click stays off. `clock.ts` maps the box's hit times to `performance.now()`: it needs about 6 s of level lines to learn the clock rate and uses arrival times until then. The app reconnects on load, and only one program can hold the port: disconnect in the app before uploading firmware or using the trainer.
- `public/trainer.html` is the standalone hardware tester (the box's own click and clock). Keep it; it speaks the same protocol as `src/trigger/protocol.ts`, so change both together with the firmware.
- Trigger box connection (`transport.ts`): Web Serial on computers. Android usually has no serial port for the box, so there `usb.ts` drives its chip over WebUSB (`usbChips.ts`: FTDI FT232R, which the Nano in use has, and CH340), with Web Serial as the fallback. `wakeLock.ts` keeps the screen on during sessions and calibration.
- Patterns: `KitLines` in `src/notation/pattern.ts` holds a list of measures per drum, all the same count. `SessionConfig.steps` covers the whole pattern, while hits, traces and the history report real measures and the step within one; look accents up with `isAccented`. In the history text, measures are separated by ` / `.
- One drum is played at a time (`ConfigForm.drum`): only its line goes into the session config, the others are drawn as a guide, and `hitCounts` in `src/input.ts` decides which hits count. The engine, charts and history still handle several lines, because older sessions have them.
- The input is chosen on Set up (`input` in `src/main.ts`, stored by `saveInput`; default trigger box on Android, MIDI kit elsewhere): only its hits count. `drumsFor` limits Tap / Space and the trigger box to the hi-hat line, labelled "Hi-hat / Tap"; only a MIDI kit plays snare and kick, which are hidden (notes kept) for the others. `accents` in a config or trace belong to the first line it has (snare, hi-hat, kick).
- A pattern can only be played once it is saved as shown (`SavedPatterns.isSaved`, checked in `updateControls` and `arm`).
- Sessions store the saved pattern's name (`patternName`), but bests and the tempo ladder still group by the notes (`pattern`); `patternNames` in `src/patterns.ts` finds the name to show for them.
