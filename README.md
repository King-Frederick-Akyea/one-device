# One Device

Your phone and laptop as one device. Clipboard, text, photos, videos and files move between them:

- **Offline**: they only need to share a network (same Wi-Fi, or the laptop on the phone's hotspot). No internet, no cloud.
- **Original quality**: files are streamed byte for byte. Nothing is recompressed.
- **Nothing to open**: copies on the laptop sync automatically. On the phone, one gesture sends (iPhone Back Tap; Android shake or tile via the companion).

## Run (laptop)

```
npm install
npm start
```

A tray icon appears. `Ctrl+Alt+Space` opens the dashboard from anywhere. Allow it through the firewall on **private** networks when Windows asks.
To connect a phone, click **Connect phone** and scan the QR code.

## How it works

| Piece | Role |
|---|---|
| `src/main/main.js` | Electron tray app: clipboard watcher, notifications, hotkey, Explorer "Send to", autostart |
| `src/main/hub.js` | LAN HTTP + WebSocket server on port 47100 (pairing key, history, streamed uploads, Range downloads, `/api/tap`) |
| `src/main/clip.js` | Clipboard adapter. Skips password-manager copies |
| `src/web/*` | The one UI, served to both the laptop window and the phone browser |

### API (header `X-Key`, the pairing key)

- `POST /api/tap`: body is the phone's clipboard. A new copy goes to the laptop; otherwise a newer laptop copy comes back as `{action, text, message}`.
- `POST /api/text`: body is text. It lands on the laptop clipboard.
- `POST /api/file`: raw body plus an `X-Filename` header. Saved to the chosen folder and announced with a notification.
- `GET /api/latest`: the laptop's latest copied text.

## Verify

`OD_SHOT=<dir> npx electron .` runs scripted traffic through the API and saves screenshots plus `log.json` (add `OD_THEME=light` for light mode).
