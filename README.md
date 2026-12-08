# One Device

Your phone and laptop as one device. Clipboard, text, photos, videos and files move between them:

- **Any network**: pair once by QR. After that it works over Wi-Fi, mobile data, anywhere, through your private Cloudflare relay.
- **No internet**: on the same Wi-Fi or hotspot it still works, directly over the local network.
- **Original quality**: files are streamed byte for byte. Nothing is recompressed.
- **Nothing to open**: laptop copies sync automatically. On iPhone, use **Share › One Device** or the Control Center / Action Button menu (Shortcuts). On Android, the installed app shows up in the Share menu.

## Pieces

| Piece | Where it runs | Role |
|---|---|---|
| `src/main/*` | Installed desktop app (Electron) | Tray, clipboard watcher (skips password managers), notifications, `Ctrl+Alt+Space`, Explorer *Send to*, auto-update |
| `src/main/hub.js` | Desktop app | The only place your data lives: history, received files, pairing key |
| `src/main/tunnel.js` | Desktop app | Holds one WebSocket to the relay room so phones can reach the laptop from anywhere |
| `relay/` | Cloudflare Worker + Durable Object | Passes requests through to the laptop. Stores nothing except a hash of the laptop's room token |
| `src/web/*` | Laptop window, phone browser (hosted on the relay) | The one UI. Also the download page (`/download.html`) |

## One-time setup (owner)

1. **Cloudflare** (free): `cd relay && npx wrangler login && npx wrangler deploy`. Note the `https://one-device.<you>.workers.dev` URL.
2. **GitHub** (free): create a repo `one-device` and push this project to it.
3. `node scripts/configure.js --relay https://one-device.<you>.workers.dev --repo <you>/one-device`, then commit.
4. Release: `git tag v0.2.0 && git push --tags`. GitHub Actions builds the Windows, Mac and Linux installers into a Release.
5. Add a `CLOUDFLARE_API_TOKEN` repo secret so phone-app changes deploy automatically (`.github/workflows/relay.yml`).

Download page: `https://one-device.<you>.workers.dev/download.html`

## Develop

```
npm install && npm start                      # desktop app from source
cd relay && npx wrangler dev                  # relay + phone app locally on :8787
OD_SHOT=<dir> npx electron .                  # LAN screenshots + checks
OD_SHOT=<dir> OD_RELAY=http://127.0.0.1:8787 npx electron .   # 12 end-to-end checks through the relay
npm run dist                                  # Windows installer into dist/
```

## API (key as `X-Key` header or `?k=`)

- `POST /api/send`: for Shortcuts. Text and links go to the laptop clipboard; images, videos and files are saved (auto-named if no `?name=`).
- `POST /api/tap`: clipboard sync in one call. Whichever side changed last wins.
- `POST /api/file`: raw body, or resumable parts (`x-upload-id`, `x-offset`, `x-total`, `x-final`).
- `GET /api/latest`: the laptop's latest copied text.
- Through the relay, prefix with `/r/<room>`.
