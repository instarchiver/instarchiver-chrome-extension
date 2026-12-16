# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Working rules

- Keep ponytail mode on (`ponytail:ponytail`, level `full`) for every session in this repo. The plugin is enabled in `.claude/settings.json`. If the "PONYTAIL MODE ACTIVE" notice is missing at session start, invoke the skill before writing code. Turn it off only when the user says "stop ponytail" or "normal mode".
- Use the Context7 MCP server (`resolve-library-id`, then `query-docs`) before writing or changing code that depends on a library or platform API: WXT, React, Tailwind v4, Vitest, Vite, and the Chrome extension APIs. Do this even for APIs you think you know, since WXT in particular changes between minor versions.

## What this is

A Manifest V3 browser extension (Chrome) built with WXT, React 19 and Tailwind v4. It lets a signed-in Instarchiver user archive Instagram posts to their account from instagram.com. The backend is a separate Django API; the website is a separate app.

## Commands

```bash
npm run dev        # WXT dev build with live reload (mode=development)
npm run build      # production build into .output/
npm run zip        # packaged zip for the store
npm run compile    # type check (wxt prepare && tsc --noEmit)
npm test           # wxt prepare && vitest run
npm run lint       # biome lint (formatter is off)

npx vitest run tests/archive.test.ts          # one file
npx vitest run tests/archive.test.ts -t "name" # one test by name
```

`npm install` points `core.hooksPath` at `.githooks/`, whose pre-commit hook lints staged files and runs `npm run compile`. `.github/workflows/ci.yml` runs lint, compile, test and build on every PR and on pushes to `master`.

`.wxt/` must exist before vitest or tsc can resolve types and the `@/` alias; `npm install` (postinstall) and `npm test` run `wxt prepare` for you. Tests live in `tests/` only and run in Node with no browser APIs, so testable logic sits in `lib/` and takes its dependencies as arguments.

## Environment

`WXT_SITE_URL` and `WXT_API_URL` (see `.env.example`) override the defaults: `localhost:3000` / `localhost:8000` in development mode, `instarchiver.net` / `api.instarchiver.net` in production. The URLs are resolved in two places that must stay in sync: `lib/config.ts` (runtime, via `import.meta.env`) and `resolveUrls` in `wxt.config.ts` (build time). The build-time copy sets `host_permissions` to the API origin and rewrites the `extension-auth` content script's `matches` to `${siteOrigin}/extensions/chrome/auth` in the `entrypoints:resolved` hook. The `matches` value written in that content script file is only a placeholder.

## Architecture

Three runtime contexts talk through `browser.runtime.sendMessage`. The background service worker is the only place that holds tokens or calls the API.

`entrypoints/background.ts` builds one session manager (`lib/auth/session.ts`) and routes messages to it. Listeners are registered synchronously at top level so MV3 wakeups don't drop events. Every message type has a sender check. `POST_ARCHIVE`, `STORY_ARCHIVE` and `AUTH_GET_STATUS` go through `isAuthorizedArchiveSender`, which accepts extension pages or the top frame of an allowed Instagram origin. `AUTH_CALLBACK` is validated inside `completeLogin`. `AUTH_START_LOGIN`, `AUTH_SYNC_ME` and `AUTH_LOGOUT` are only accepted from extension pages (no `sender.tab`).

`lib/auth/session.ts` (`createSessionManager`) owns login, logout, `/authentication/me/` sync, JWT refresh and post archiving. All its dependencies (storage slots, `fetchFn`, `createTab`, `now`, `keepAlive`) are injected so tests can drive it. A `sessionEpoch` counter guards against stale refreshes or archives finishing after a logout or re-login. Concurrent refreshes share one promise, and duplicate archive requests for the same URL share one in-flight promise. While an archive runs, a `keepAlive` interval pings `runtime.getPlatformInfo` so the service worker isn't suspended mid-request.

Login handshake: the popup sends `AUTH_START_LOGIN`. The background stores a `PendingAuth` (random state, tab id, timestamp) in `session:` storage and opens the site's `/extensions/chrome/auth` page. The site `postMessage`s the tokens. `entrypoints/extension-auth.content.ts` forwards them as `AUTH_CALLBACK`, and the background checks them with `validateAuthCallback` (`lib/auth/handshake.ts`): same tab, top frame, exact origin and path, matching state, 10 minute TTL. The content script then posts an ACK back to the page.

Storage (`lib/auth/storage.ts`, `lib/settings/storage.ts`): `local:auth.session` holds the tokens and user and should only be read by the background. `local:auth.status` holds `{authenticated, userId}`, a token-free mirror that content scripts and the popup watch. `session:auth.pending` holds the in-progress handshake. `local:settings.autoArchiveStories` (boolean, default `true`) toggles automatic story archiving on story pages.

`lib/api/client.ts` wraps fetch with a timeout, `credentials: "omit"` (so Django session cookies can't override the Bearer token), and refresh-on-401 with one retry. `user_inactive` and `user_not_found` count as terminal and log the user out.

### Instagram content script

`entrypoints/instagram-archive.content.tsx` mounts a shadow-root React UI (`ArchiveOverlay`) only when the user is signed in and is on a post page, on a profile page, or hovering a post link in a feed or grid. The overlay is also shown while a session-expired notice is up. Hover detection and positioning live in `lib/instagram/hover.ts`. SPA navigation is tracked through the Navigation API's `currententrychange`, with WXT's `wxt:locationchange` as fallback.

UI state lives in a small external store (`entrypoints/instagram-archive/store.ts`) that the overlay reads through `useSyncExternalStore`. It keeps separate state for the current page's post and the hovered post.

Archiving happens in the content script first, then the background. The content script calls `fetchInstagramPostMetadata` (`lib/instagram/metadata.ts`) with the page's own origin and cookies. It tries, in order, the `/api/v1/media/{id}/info/` API (media id derived from the shortcode in `lib/instagram/url.ts`), the `?__a=1&__d=dis` JSON, script JSON already in the document, and JSON embedded in fetched HTML. The normalized metadata, minus its `raw` field, goes to the background as `POST_ARCHIVE { url, raw }`. The background POSTs it to `/instagram/posts/` (`lib/posts/archive.ts`), treats any 2xx as success (the backend saves the post later in Celery), and maps API errors to `ArchivePostErrorCode` plus a user-facing message. Stories work the same way via `fetchInstagramStoryMetadata`, sending `STORY_ARCHIVE { raw }` to `/instagram/stories/`. Viewing a `/stories/{username}/` or `/stories/{username}/{mediaId}/` page while signed in and visible automatically archives the story after a short settle delay, while the pill shows status and allows manual retry.

On a profile root page (`/{username}/`, matched by `extractInstagramProfileUsername`), the overlay shows an "Archive all posts" button. `runProfileArchive` (`lib/instagram/profile.ts`) uses no profile or feed API. It reads post links from the grid with `collectPostLinks` (`lib/instagram/hover.ts`), scrolls each new post to the middle of the screen, archives it through the same path as a single post (`fetchInstagramPostMetadata`, then `POST_ARCHIVE`), and scrolls the window so Instagram loads more rows. It ends after a few scrolls turn up no new posts. It stops early on `SESSION_EXPIRED`, `RATE_LIMITED`, or five failed posts in a row. The store aborts it when the user presses Stop, leaves the profile (opening a post modal counts), or signs out. While it runs, each grid tile gets a status badge (Waiting, Archiving, OK, Failed) from `entrypoints/instagram-archive/post-badges.ts`. The badges sit in Instagram's DOM with inline styles, get reapplied on scroll because Instagram remounts tiles, and are removed when the profile state goes back to idle.

`lib/instagram/url.ts` is the single source for allowed Instagram hosts and for canonicalizing post URLs (`/p/`, `/reel/`, `/reels/`, `/tv/` and `/share/` links). Use `normalizeInstagramPostUrl` instead of parsing URLs by hand.

### Popup

`entrypoints/popup/` shows sign-in, sign-out, and the Auto-archive stories toggle when signed in. `use-auth.ts` watches `authSessionStorage` and sends the `AUTH_*` messages.

## Conventions

- Imports use the `@/` alias for the repo root (configured by WXT and mirrored in `vitest.config.ts`).
- Import from `wxt/browser`, `wxt/utils/*` and `wxt/utils/storage`, not `chrome.*`.
- Message payloads from other contexts are `unknown` until checked by a type guard (`isAuthMessage`, `isPostArchiveMessage`, `isAuthTokens`).
