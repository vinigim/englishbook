# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install          # install dependencies
npm run dev          # start dev server at localhost:3000
npm run build        # production build (type-check + compile)
```

There is no test suite, and **`npm run lint` has no config** (no `.eslintrc*` exists, so
`next lint` drops into interactive setup). **`npm run build` is the only static safety
net** — run it after every change.

## Architecture

**Lux Derma** is a Next.js 15 App Router app for a Brazilian company that rents medical
lasers to doctors and aesthetic clinics. It has two areas, both behind the same login:

| Path | What |
|---|---|
| `/derma-lux` | Rental agenda: equipment, rentals, availability, schedule blocks |
| `/derma-lux/leads` | Radar de Leads — WhatsApp conversations analyzed by AI. "Fila do dia" on top (`fila-do-dia.ts`, cron 6h on weekdays, `fila_do_dia` table `0032`) |
| `/derma-lux/parametros` | AI recommender for SmartXide Punto (CO2 laser) settings |
| `/derma-lux/manuseio` | Field checklists (install / uninstall the laser). Static steps in `procedimentos.ts`, progress in `localStorage` only; a finished checklist is sent through the owner's WhatsApp (`whatsapp://send?text=`, no number), optionally tagged with a rental from yesterday–tomorrow |
| `oculos-g2/` | Even G2 glasses app showing a rental's saved settings (own `package.json`) |
| `ferramentas/varredura/` | Python lead sweep (catalogo.med.br + Doctoralia) run by a scheduled session on the first Monday of each half-month; reads the Radar base from `/api/varredura/base` (`VARREDURA_TOKEN`). See its README |

`/` redirects to `/derma-lux` (`next.config.mjs`). UI language is pt-BR throughout.

> The repo began as **EnglishBook**, an unrelated English-lesson booking platform. That
> app was removed. Its tables still exist in Supabase but nothing reads them — see
> `supabase/migrations/0001_initial_schema.sql` for the details and the one live
> leftover (the `handle_new_user()` trigger).

### Auth

Plain "any authenticated user" — there are no roles. `src/app/derma-lux/(app)/layout.tsx`
calls `supabase.auth.getUser()` and redirects to `/derma-lux/login` when absent. Server
Actions repeat the check via a local `requireSupabase()` helper.

`src/middleware.ts` → `updateSession()` only refreshes the session cookie. It guards
nothing, but must keep running or sessions expire mid-use. Its matcher excludes
`api/webhooks` and `api/whatsapp`, which authenticate themselves.

Accounts are created from the Supabase dashboard, not from the app. Password recovery is
also triggered there; `/auth/callback` exchanges the emailed code for a session.

### Supabase client selection

| Import | Use when |
|---|---|
| `src/lib/supabase/server.ts` | Server Components, Server Actions, Route Handlers |
| `src/lib/supabase/client.ts` | Client Components (`"use client"`) |
| `src/lib/supabase/admin.ts` | Route Handlers that must bypass RLS (`SERVICE_ROLE_KEY`) |
| `src/lib/supabase/middleware.ts` | Only `src/middleware.ts` |

Never import `admin.ts` from client-side code.

⚠️ `config.ts` has the project URL and anon key **hardcoded as fallbacks**, but
`admin.ts` reads `process.env.NEXT_PUBLIC_SUPABASE_URL!` directly. If that env var is
unset, the browser/server clients silently work and only the admin paths break — at
runtime, never at build.

### Radar de Leads

Full documentation in `src/app/derma-lux/LEADS.md`. The short version:

1. **Ingest** — `/api/whatsapp/webhook` (new messages) and `/api/whatsapp/backfill`
   (history, NDJSON, resumable). Both funnel through `src/lib/whatsapp/ingest.ts`.
   Instagram DM sync (`/api/instagram/sync`, `src/lib/instagram/`) exists but has
   **no UI**: the Meta app is in development mode and the API returns zero
   conversations without App Review, which the owner declined. See LEADS.md.
2. **Provider adapter** — `src/lib/whatsapp/provider.ts` is the interface;
   `evolution.ts` talks to a self-hosted Evolution API; `mock.ts` replays fixtures
   through the *same parser*, so tests exercise production code.
3. **Analyze** — `src/lib/ai/lead-analysis.ts`. Haiku triages every lead, Sonnet drafts
   the message only for hot/warm leads or on demand.
4. **Suggest** — the lead page shows the draft with a copy button and a `wa.me` link.
5. **Whose turn** — `estadoContato()` in `leads-shared.ts` reduces each lead to one
   of three exclusive states (`devo_responder`, `aguardando_ele`, `nunca_abordado`),
   which drive a badge and three filter chips. Only facts count as "sent": the sync
   bringing our own WhatsApp message back, or the manual Instagram marker
   (`instagram_sent_at`). Copying
   the draft and opening `wa.me` do not.

6. **WhatsApp check** — `verificarWhatsApp()` asks WhatsApp (Evolution
   `/chat/whatsappNumbers`) whether a number (landline or mobile) with no synced
   conversation has an account, once per number, stored in `wa_leads.whatsapp_existe` (`0020`). The lead
   page runs it on open; the inbox has a batch button.

7. **Janelas da rota** — `/derma-lux/leads/janelas`, logic in `janelas.ts`. A free day
   next to a booked rental (same device) is offered at 15% off to leads within 100 km
   (straight line). Cities come from `src/lib/geo/` (static IBGE table, server-only —
   never import it from a client component). The Instagram version carries a public
   short link `/j/<codigo>` (outside the middleware) that opens the company WhatsApp
   (`LUX_WHATSAPP`) with the interest pre-written; clicks and replies with the code
   land in `janela_ofertas` (`0023`).

Sending goes through the server since `0043`: `enviarWhatsApp()` in
`src/lib/whatsapp/envio.ts` (route `/api/whatsapp/enviar`) is the ONLY caller of
`provider.sendText()`. It enforces the release flag and test numbers
(`wa_envio_config`), the anti-duplicate key (unique `wa_envios.chave`), the
pending-send block, the daily first-contact limit and the audit log
(`wa_envios_log`). Never call `sendText()` from anywhere else. See LEADS.md,
"Envio pelo servidor (0043)".

### Parâmetros CO2 (laser settings recommender)

The form posts a case (indication, region, Fitzpatrick type, history) to
`/api/laser/recomendar`, which asks Opus (`LASER_MODEL`, default `claude-opus-5-5`)
for every SmartXide Punto setting with its reason and the knowledge-base ids it used.

- **Knowledge base** — `src/lib/laser/base-conhecimento.ts`. Small enough (~12k tokens
  with the instructions) to go whole into a cached system block, so there is no vector
  search. The top-weight source is the **Premium (DEKA-authorized) training protocol**,
  transcribed in `src/lib/laser/protocolo-premium.ts`: it generates the `premium-*`
  chunks and the per-phototype limits the guards check against. Pulse physics per that
  protocol: heat HP < DP < SP, ablation SP < DP < HP; HP has no adjustable time
  (`dwell_time_us` is null). Gynecology pages were left out on purpose. Ids are stable and stored in saved consultations: never rename one. Any text
  change → bump `KB_VERSAO`; keep the array order fixed or the prompt cache breaks.
- **Guards in code** — `src/lib/laser/guardas.ts`. Absolute contraindications block the
  request before any API call; device limits and conservative phototype/region rules
  are checked on the answer and shown as warnings. Warnings never silently rewrite the
  model's numbers.
- **Persistence** — `laser_consultas` (`0021`, `lux_staff` RLS). Same case + same
  `KB_VERSAO`/`PROMPT_VERSAO`/model → the saved answer is copied into a new row for free
  (`reaproveitada_de`), so every request keeps its own rental link and realized
  settings. The route checks `lux_staff` itself before spending on the API.
- **Rental link** (`0022`) — `rental_id` ties a consultation to an agenda rental, which
  gives the doctor (`rentals.client`, free text), the day and the device.
  `parametros_realizados` stores what the doctor actually used. The page searches by
  doctor name; reads fall back to the pre-0022 shape when the columns are missing.
- **Photos** — optional, up to 3, **analyzed and discarded**: compressed in the browser
  (1568 px JPEG, EXIF dropped), sent as multipart, validated by magic bytes in
  `src/lib/laser/fotos.ts`, passed to the model and never stored anywhere. Only the
  model's text (`analise_foto`) is saved. A consultation with photos is never reused
  from or offered to the content-hash cache.

- **Training lesson** — `AulaParametros.tsx`: a "▶ Aula" button opens an animated,
  video-like walkthrough (11 scenes, play/pause, optional browser `speechSynthesis`
  narration in pt-BR). Drawings reuse `IlustracaoPele.tsx`; texts follow the `param-*`
  KB chunks, so review them when those chunks change. No AI call.

- **Even G2 glasses** (`0024`, `oculos-g2/`) — a staff-generated 8-char code per rental
  (`laser_oculos_acessos`) opens `GET /api/oculos/<codigo>`: public, service role, CORS
  open, valid from the day before the rental to two days after. It returns display-ready
  text built by `src/lib/laser/oculos.ts`; the glasses app (separate Vite project, excluded
  from the root `tsconfig`) only paginates and draws. Read-only, never calls the AI.
  The owner uses a **personal code** instead (`0025`, `laser_oculos_pessoal`, one per
  staff user, shown at the top of the page): no date window, opens the 20 most recent
  consultations. The route checks personal codes first, then rental codes.

### Two caching layers in the AI pipeline (this is the owner's money)

- **Content hash** — `contentHash()` hashes the transcript + lead data + `PROMPT_VERSION`.
  A matching row in `wa_lead_analyses` is reused with no API call. Bumping
  `PROMPT_VERSION` in `src/lib/ai/prompt.ts` invalidates everything on purpose.
- **Prompt cache** — the stable system block carries `cache_control` and precedes the
  volatile context, so in a batch only the first analysis pays for it. Keep the
  equipment catalog sorted deterministically or the prefix breaks.

Every analysis records model, tokens and `cost_usd`. Prices live in `src/lib/ai/cost.ts`.

### Database

Migrations are numbered `NNNN_snake_case.sql` and **applied by hand in the Supabase SQL
Editor** — there is no Supabase CLI setup and no `config.toml`.

`0004`–`0009` are the agenda. `0010` onward is the Radar. `0001`–`0003` are dead EnglishBook
schema kept as documentation.

Style (follow `0004` and `0010`): `create table if not exists public.x`,
`gen_random_uuid()`, `text + check (...)` instead of new enums, `drop policy if exists`
before `create policy`, realtime registration inside a
`do $$ ... exception when duplicate_object then null` block, Portuguese comments with
`-- ===` banners. Everything must be safe to re-run.

**RLS differs between the two areas, on purpose:**

- Agenda tables (`rentals`, `equipment`, `blocks`) use `for all to authenticated using (true)`.
- Lead tables use an allowlist — `exists (select 1 from lux_staff where user_id = auth.uid())`.
  They hold WhatsApp conversations that can contain patient data (LGPD art. 11), and the
  Supabase project is shared with legacy accounts. New rows in `lux_staff` are inserted
  manually.

### Key conventions

- Timestamps are `timestamptz` in UTC; display converts at render time (`America/Sao_Paulo`)
- Agenda prices are `numeric(10,2)` in BRL (note: **not** cents)
- Zod validates every Route Handler body and Server Action input
- Server Actions return `ActionResult = { ok: boolean; error?: string }`, use
  `parsed.error.issues[0]?.message`, and end with `revalidatePath()`
- Route Handlers: `export const runtime = "nodejs"`, `export const dynamic = "force-dynamic"`,
  errors as `NextResponse.json({ error: "snake_case" }, { status })`, logs prefixed `[route-name]`
- `src/components/ui/` holds Button, Card, Badge, Alert, Input, Container — prefer these.
  There is no Table, Select, Textarea, Modal or Tabs; modals are hand-rolled per feature
  (see `RentalModal.tsx`). `Alert` lives inside `Badge.tsx`.
- `src/lib/utils.ts` has only `cn()`. Formatting helpers are per-area: `shared.ts` for the
  agenda, `leads-shared.ts` for the Radar.
- Server Actions are capped at 2 MB (`next.config.mjs`), so file uploads must go through a
  Route Handler with `formData()`

### Known gaps

- **One cron in `vercel.json`**: `/api/cron/fila-do-dia` at 09:00 UTC Monday–Friday
  (6h in São Paulo; no queue on weekends; Hobby fires anytime within that hour). It needs `CRON_SECRET` set in Vercel
  or it answers 401. Hobby allows 2 crons at daily granularity, so one slot is left.
- No password-reset page — recovery is triggered from the Supabase dashboard
- No way to send a WhatsApp message from the panel (deliberate, see above)
