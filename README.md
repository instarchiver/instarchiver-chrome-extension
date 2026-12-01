# Instarchiver Chrome extension

Archive Instagram posts to your Instarchiver account straight from instagram.com. Once you sign in, an archive button shows up on post pages and when you hover a post in a feed or profile grid.

Built with [WXT](https://wxt.dev), React 19 and Tailwind CSS v4 as a Manifest V3 extension.

## Setup

```bash
npm install
```

`postinstall` runs `wxt prepare`, which generates the `.wxt/` types the editor, `tsc` and the tests depend on.

### Environment

The extension talks to two services: the Instarchiver website (for sign-in) and the API. Defaults depend on the build mode:

| Mode | `WXT_SITE_URL` | `WXT_API_URL` |
| --- | --- | --- |
| development (`npm run dev`) | `http://localhost:3000` | `http://localhost:8000` |
| production (`npm run build`) | `https://instarchiver.net` | `https://api.instarchiver.net` |

To point at another environment, copy `.env.example` to `.env.development.local` (or `.env.production.local`) and set either variable. The values are read at build time, so restart `npm run dev` after changing them.

## Development

```bash
npm run dev
```

WXT builds into `.output/chrome-mv3-dev` and reloads on file changes. If it can't open Chrome for you (WSL, for example), load the extension by hand: open `chrome://extensions`, turn on Developer mode, click "Load unpacked" and pick `.output/chrome-mv3-dev`.

To sign in, click the extension icon and start sign-in from the popup. It opens the website's `/extensions/chrome/auth` page, which hands the tokens back to the extension.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Development build with live reload |
| `npm run build` | Production build into `.output/chrome-mv3` |
| `npm run zip` | Production zip for the Chrome Web Store |
| `npm run compile` | Type check |
| `npm test` | Run the Vitest suite |

Run a single test file with `npx vitest run tests/archive.test.ts`, or one test with `-t "test name"`.

## Project layout

- `entrypoints/background.ts` is the service worker. It holds the auth tokens and makes every API call.
- `entrypoints/instagram-archive.content.tsx` runs on Instagram, reads post metadata from the page and renders the archive overlay.
- `entrypoints/extension-auth.content.ts` runs on the website's sign-in page and passes the tokens to the background.
- `entrypoints/popup/` is the toolbar popup for signing in and out.
- `lib/` holds the logic shared by these entry points (auth session, API client, Instagram URL and metadata parsing, archive requests). The tests in `tests/` cover it.

See [CLAUDE.md](CLAUDE.md) for a closer look at the architecture and message flow.
