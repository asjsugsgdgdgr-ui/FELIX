# FELIX — Messenger Bot & Two-Session Control Panel

A private web control panel for two independent FELIX Messenger sessions. Each session has its own login state, runtime data, statistics, developer IDs, bot nickname, and nickname-protection settings. On first start, the panel copies `config.example.json` into the selected data directory as `config.json` when no runtime configuration exists.

## Requirements

- Node.js 24 or newer
- npm
- FFmpeg and yt-dlp (installed automatically by the included Dockerfile)
- A valid Messenger appState JSON for each account

## Run locally

```bash
npm install
cp config.example.json config.json
# Set a private panel password (at least 12 characters)
export PANEL_PASSWORD='replace-with-a-long-private-password'
export FELIX_DATA_DIR="$PWD/data"
npm start
```

Open `http://localhost:3000`. The panel refuses to start unless `PANEL_PASSWORD` is set to a private value at least 12 bytes long.

From **إدارة الجلسات**, upload a separate appState file for each session, save its developer IDs and nickname settings, then start it. Session 1 uses `appState.json`; session 2 uses `appState2.json`.

## Railway deployment

Deploy as a **Web Service** with start command `npm start`. Add a persistent Volume (for example `/data`) and set:

- `FELIX_DATA_DIR=/data`
- `PANEL_PASSWORD` to a strong private password (at least 12 bytes)
- Mount a Railway Volume at `/data` so appState, settings, logs, and statistics survive restarts
- `AUTO_START_SESSIONS=false` initially, until appState files have been uploaded (optional)

Railway supplies `PORT`; the panel listens on `0.0.0.0` and exposes `/health`. The Docker image includes yt-dlp, FFmpeg, ImageMagick, librsvg, and Noto fonts for music conversion and status-card rendering. Upload the appState files through the authenticated panel.

## Standalone bot

For one standalone bot process without the web panel, set `FELIX_SESSION_ID=1` (or `2`), place the matching appState file in `FELIX_DATA_DIR`, and run `npm run start:bot`.

## Session status image

Run `/جلسة` (or `/session`) in Messenger to generate a new live-status PNG on every request. The card reports the control-panel uptime and connectivity, both session states, the current bot uptime, live message/command totals and memory usage. The temporary PNG is deleted after sending, including when sending fails. The panel writes a small heartbeat file in `FELIX_DATA_DIR`; a heartbeat older than 15 seconds is marked unavailable rather than presented as live.

## Music command

Use `/mu [song name]` (or `/أغنية [song name]`) to search YouTube and send the selected audio as an MP3 attachment. The Dockerfile installs FFmpeg and yt-dlp for the conversion process. The bot limits the selected result to 8 minutes and the output to 19 MB; if audio preparation fails, it sends the original result link instead. Temporary audio files are removed after the send attempt.

## Security

Never commit or share `appState*.json`, `config.json`, cookies, API keys, or backup folders. The ZIP excludes active login sessions and private runtime configuration. Use a persistent, access-controlled volume for runtime data.
