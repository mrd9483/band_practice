# Drum Practice (drum timing trainer)

Vite + TypeScript app: MIDI / piezo trigger box / Space input, notated patterns with accents, timing and intensity scoring, charts, history with cloud sync.

- Live: https://mrd9483.github.io/drum_practice/ (GitHub Pages, deployed by `.github/workflows/pages.yml` on push to `main`; `VITE_BASE=/drum_practice/` in `vite.config.ts`).
- Checks: `npm run typecheck` (app + `tsconfig.node.json` for `api/` and `neon.ts`), `npm test`, `npm run build`.

## Backend (Neon)

- Project `drum-practice` (`twilight-sky-78285272`), region `aws-us-east-2`, branch `main`; services declared in `neon.ts`; linked via `.neon`.
- Auth: Neon Managed Better Auth, GitHub OAuth only (email/password and shared Google are disabled). Trusted domain: `https://mrd9483.github.io`; localhost allowed.
- API: Neon Function `api/index.ts` (Hono). Verifies the Neon Auth JWT, allows only user ids in `ALLOWED_USER_IDS` (403 otherwise), stores sessions in the `sessions` table and lesson plans in `plans` (`api/schema.sql`, apply with `npm run db:migrate`). The browser never talks to Postgres; no Data API.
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
- Trigger box connection (`transport.ts`): Web Serial on computers. Android usually has no serial port for the box, so there `usb.ts` drives its chip over WebUSB (`usbChips.ts`: FTDI FT232R, which the Nano in use has, and CH340), with Web Serial as the fallback. `wakeLock.ts` keeps the screen on during sessions, plans and calibration.
