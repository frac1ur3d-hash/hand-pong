# Packaging Hand Pong for Telegram & Reddit

## 1. Bundle Assets
Run `.\package.ps1` from `hand-pong/` to build the Rust WASM core and copy all static files (`index.html`, `game.js`, `audio.js`, `platform.js`, `hand_pong_core.wasm`) into:
- `dist/telegram/`
- `platforms/reddit-devvit/webroot/`

---

## 2. Telegram Mini App Setup
1. Deploy `dist/telegram/` to any HTTPS host (Cloudflare Pages, Vercel, Netlify, or GitHub Pages).
2. Open **@BotFather** in Telegram:
   - Run `/newbot` (if you don't have one yet).
   - Run `/newapp` or `/mybots` -> **Bot Settings** -> **Menu Button** -> set the HTTPS URL.
3. **Scoreboard:** `platform.js` uses `Telegram.WebApp.CloudStorage` for per-user best rally & W/L persistence and `Telegram.WebApp.HapticFeedback` for hit/score haptics. (For a global cross-user Telegram leaderboard, point a small Cloudflare Worker / Vercel API at `submitScore`.)

---

## 3. Reddit Devvit Web Setup
1. Install Devvit CLI: `npm i -g devvit` and run `devvit login`.
2. Inside `platforms/reddit-devvit/`, run `npm install` and `devvit playtest <your-test-subreddit>`.
3. **Important Reddit Caveats:**
   - **Camera & CSP:** Reddit's Devvit WebView sandbox may block `getUserMedia` camera access or external CDN fetches (`cdn.jsdelivr.net` / `storage.googleapis.com`).
   - If camera/CDN is blocked in your target subreddit WebView, bundle `@mediapipe/tasks-vision` + `hand_landmarker.task` locally into `webroot/vendor/` and rely on the built-in mouse/touch fallback when `getUserMedia` is restricted.
   - **Scoreboard:** `platforms/reddit-devvit/src/main.tsx` automatically persists the top-10 subreddit leaderboard in **Reddit Redis** (`context.redis`).
