# Instarchiver Chrome extension

Instagram posts vanish. People delete them, accounts go private, and the post you swore you'd come back to is gone. This extension saves posts to your Instarchiver account before that happens, because screenshots were apparently too much effort.

Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/cghdkijlgdlkkjaemkpginlmaifldddd), sign in from the toolbar popup, then click the archive button on any Instagram post. Profile pages also get an "Archive all posts" button, for when you trust nobody.

## For developers

Three commands. You'll manage.

```bash
npm install     # also runs wxt prepare
npm run dev     # live-reload build in .output/chrome-mv3-dev
npm test
```

If WXT can't open Chrome for you (hello, WSL), open `chrome://extensions`, turn on Developer mode, click "Load unpacked" and pick `.output/chrome-mv3-dev`. By hand. Like it's 2012.

Dev builds talk to `localhost:3000` (site) and `localhost:8000` (API). Production builds talk to `instarchiver.net` and `api.instarchiver.net`. To point somewhere else, copy `.env.example` to `.env.development.local` and set `WXT_SITE_URL` or `WXT_API_URL`. Then restart `npm run dev`, since the values are baked in at build time and the extension does not read your mind.

Other scripts: `npm run build`, `npm run zip` (store package), `npm run compile` (type check) and `npm run lint` (Biome). A pre-commit hook runs lint and the type check for you, so you can't "forget". CI runs everything again on every PR anyway.
