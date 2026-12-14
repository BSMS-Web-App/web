<div align="center">
  <img src="img/icon.png" alt="BSMS Web Logo" width="125" height="125">

  <h1>BSMS Web</h1>

  <p><strong>A web platform for communication, browsing, gaming, and account management.</strong></p>

  <p>One site for messaging, a web browser, games, countdowns, and the tools that keep the community running.</p>

  [![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
  [![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js)](https://nodejs.org/)
  [![Express](https://img.shields.io/badge/Express-5.x-black?logo=express)](https://expressjs.com/)
  [![Database](https://img.shields.io/badge/Database-Self--Hosted-6A5ACD)](https://bsms-web.com)
  [![Hosting](https://img.shields.io/badge/Hosting-Vercel-black?logo=vercel)](https://vercel.com/)

  [Website](https://bsms-web.com) · [Report a Bug](https://bsms-web.com/support?type=bug) · [View Releases](https://github.com/BSMS-Web-App/web/releases)
</div>

---

## About

**BSMS Web** is a full-stack web application. It brings several features into one account and one look: messaging, a browser, games, countdowns, support, and administration.

The production website is at [bsms-web.com](https://bsms-web.com). Vercel serves the pages. A Node.js and Express application API answers the site calls. A Mac mini holds the database, the uploaded media, and the Browser service. A Cloudflare Tunnel carries the public addresses to the Mac. A separate Cloudflare Worker serves the Cloud Reader.

## Features

Every feature below is part of the repository. Each one is listed with the same weight.

### Accounts and profiles

Registration, sign-in, sessions, password change, and profile settings. Each account keeps its own name, picture, and play time. Profile pictures are uploaded through a signed upload flow.

### Chat

Direct messages and group conversations, with presence, message history, and file attachments. Chat has its own page at `/chat`, with the aliases `/c` and `/rooms`.

### Voice chat (beta)

Audio calls in direct messages and groups, using a self-hosted LiveKit server. The application API checks the session and the conversation membership, then gives a short-lived room token.

### Browser (beta)

A web browser inside the site at `/browser`. It has tabs, a history, bookmarks, a console panel, an engine choice, and internal `bsmsweb://` pages. DuckDuckGo is the default search engine. The Scramjet engine loads sites through the Mac API, and a classic engine is the fallback. A sign-in is required. Each account has its own cookies, site storage, history, and data count, with a 5 GB daily limit that resets at midnight Eastern time.

### Cloud Reader

A read-only reader served by a Cloudflare Worker at `reader.bsms-web.com`. It fetches allowlisted pages from the network edge. It does not run scripts, forms, or downloads.

### Games

A games list at `/g` and a player at `/game-player`. Games keep cloud saves and a play time count for the signed-in account.

### Countdowns and events

Countdown pages and event content, with a live timer and event details on the home page and the events page.

### Announcements and updates

Site announcements for the home page, plus an updates feed. Only administrators can post them. Each post goes through the text moderation check.

### Support and reports

Support conversations between a user and the team, plus bug reports and feature requests. Both use the same moderation check as chat.

### User directory and presence

A user list at `/users` with search, presence, and account lookups. Presence is shared with chat and with the games pages.

### Administration

An admin area for accounts, announcements, moderation, and site settings. Admin calls check the account role before they change data.

### Content moderation

Text checks run in `api/moderation.js`. Local Glin Profanity always runs. OpenAI Moderation is optional and runs only when its key is set. If no provider can run, the text is refused.

### Legal and privacy pages

Privacy, terms, and policy pages, with a legal-policy check that records acceptance for the signed-in account.

### Developer portal

A preview deployment portal at `dev.bsms-web.com/dev-portal/`. It signs in with GitHub, checks write access, lists the branches a developer may use, and starts deployments inside per-developer limits.

### Error and offline pages

Custom `401`, `404`, and offline pages, a service worker for cached navigation, and a connection monitor that shows the state of the API.

## Documentation

| Document | Description |
| --- | --- |
| [Contributing Guide](CONTRIBUTING.md) | Branching rules, development workflow, and pull-request expectations. |
| [Security Policy](SECURITY.md) | How to report a security problem in private. |
| [Mac Database, Media, and Browser API](mac-api/README.md) | Database API, media endpoints, Browser endpoints, and operations. |
| [Voice Infrastructure](mac-api/voice/README.md) | LiveKit setup, network needs, environment variables, and call tests. |
| [Server Deployment](mac-api/deploy/README.md) | Moving the API to a free server, with checks and a guard. |
| [Cloud Reader Worker](worker/README.md) | Reader limits, secrets, and deployment. |
| [Developer Portal](dev-portal/README.md) | Portal pages, API routes, branch access, and setup. |
| [GitHub Releases](https://github.com/BSMS-Web-App/web/releases) | Tagged releases and their notes. |
| [Issues](https://github.com/BSMS-Web-App/web/issues) | Bug reports, feature requests, and known problems. |
| [Pull Requests](https://github.com/BSMS-Web-App/web/pulls) | Proposed changes under review. |
| [License](LICENSE) | The license for this source code. |

## Technology Stack

| Technology | Purpose |
| --- | --- |
| HTML, CSS, JavaScript | Pages, styles, and client-side behavior for every feature |
| Node.js | Runtime for the application API and the Mac API |
| Express 5 | Routing and middleware for both APIs |
| Scramjet and Wisp (55GMS) | Browser engine and its WebSocket connection server, in `sj/` |
| WebAssembly | Browser engine core, loaded in the frame |
| JSON database with a journal | Persistent data in a snapshot plus a write-ahead journal |
| Cloudflare Tunnel | Public addresses for the Mac services |
| Cloudflare Workers | Cloud Reader at the network edge |
| Vercel | Website hosting and preview deployments |
| LiveKit and WebRTC | Voice call tokens and audio transport |
| Glin Profanity | Local text check, with Unicode and leetspeak handling |
| OpenAI Moderation API | Optional second text check, `omni-moderation-latest` |
| GitHub OAuth and Vercel API | Developer portal sign-in and deployments |

The root `package.json` holds Express, Glin Profanity, Express Rate Limit, ipaddr.js, dotenv, and the LiveKit Server SDK. The Mac API has its own package manifest. The voice client loads from jsDelivr.

## Production Architecture

- **Website:** Vercel serves the frontend at `https://bsms-web.com`. The API origin is set in `js/api-origin.js`.
- **Application API:** Node.js and Express answer the site calls: accounts, chat, voice tokens, games, reports, announcements, support, portal, and moderation.
- **Mac API:** the Mac mini runs one service on `127.0.0.1:4901`. It holds the database, the media, and the Browser proxy, and it answers `https://api.bsms-web.com`.
- **Browser service:** the same Mac service gives the Browser its session, page tickets, connection tickets, usage, and site storage. The frame files come from `/sj`.
- **Media:** the Mac stores uploads and serves public media at `https://media.bsms-web.com`.
- **Persistence:** data lives in a JSON snapshot and a JSON Lines journal. The Browser keeps cookies, site storage, and data counts in `browser-state.json` next to the snapshot.
- **Voice:** the application API issues room tokens. LiveKit carries the audio. The media ports need direct reach, so they do not use a normal tunnel route.
- **Cloud Reader:** a Cloudflare Worker fetches allowlisted pages. It asks the Mac API only to check the session.
- **Secrets:** database, OpenAI, LiveKit, portal, and reader keys belong in server-side environment variables. Never put them in browser code, public Vercel variables, or committed files.

The Mac API is bound to loopback. Do not open port 4901 to the public internet.

## Content Moderation

`api/moderation.js` is the only moderation entry point. Chat, announcements, reports, support, and the profanity filter all call it.

Two providers can answer:

1. **Glin Profanity** runs inside the application API. It checks several languages, normalizes Unicode, and detects leetspeak.
2. **OpenAI Moderation** runs only when `OPENAI_API_KEY` is set. The server sends the text to `https://api.openai.com/v1/moderations`.

A submission is blocked when either provider flags it. If one provider cannot run, the other result is used. If neither can run, the text is refused. When OpenAI is on, the text leaves the server, so keep the key private. The check reads text only. It does not read images, audio, or video.

## Domains and Routes

| Address | Serves |
| --- | --- |
| `https://bsms-web.com` | Website home |
| `/accounts` | Accounts and profiles (`/account` redirects here) |
| `/chat` | Chat (`/c` and `/rooms` redirect here) |
| `/browser` | Browser (beta) |
| `/g` | Games list (`/games` redirects here) |
| `/g/:slug` | Game player |
| `/events` | Events |
| `/countdown` | Countdown |
| `/users` | User directory |
| `/support` | Support and reports |
| `/privacy`, `/terms` | Legal pages |
| `https://api.bsms-web.com` | Mac API: database, media, Browser, `/sj` frame files, and `/wisp` |
| `https://media.bsms-web.com` | Public media |
| `https://voice.bsms-web.com` | LiveKit signaling |
| `https://reader.bsms-web.com` | Cloud Reader |
| `https://dev.bsms-web.com` | Developer portal |

## Environment Configuration

The repository includes `.env.example` and service example files. They are templates. Keep real environment files out of Git.

- **Application API:** `BSMS_WEB_API_URL`, `BSMS_WEB_API_KEY`, `APP_ALLOWED_ORIGINS`, `APP_HOST`, `APP_PORT`.
- **Moderation:** `OPENAI_API_KEY` is optional. Without it, only the local check runs.
- **Voice:** `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`.
- **Developer portal:** `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `PORTAL_SESSION_SECRET`, `GITHUB_OAUTH_REDIRECT_URL`, `VERCEL_API_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID`, `VERCEL_REPO_ID`, `VERCEL_PROJECT_NAME`, and the portal limits.
- **Mac API:** `BSMS_WEB_API_KEY`, `BSMS_WEB_DATA_FILE`, `BSMS_WEB_MEDIA_DIR`, `BSMS_WEB_API_HOST`, `BSMS_WEB_API_PORT`, `BSMS_WEB_BROWSER_STATE_FILE`.
- **Browser testing only:** `BSMS_WEB_BROWSER_OPEN=true` lets the Browser start without a sign-in. Leave it unset in production.
- **Cloud Reader:** `BSMS_WEB_API_KEY`, `READER_SIGNING_SECRET`, `BSMS_WEB_API_URL`, and its origin list.

Keep production, preview, and development keys apart.

## Development and Contributions

Use a development branch. Preview deployments test a change before it reaches production. Preview hosts are development infrastructure, not public addresses.

Before a pull request:

1. Read the open issues and pull requests, so you do not repeat work.
2. Say what the change does and why.
3. Keep the change small and on one topic.
4. Test the feature you touched.
5. Never commit keys, user data, or database exports.

For a security problem, follow [SECURITY.md](SECURITY.md) and do not open a public issue.

## Security

BSMS Web keeps accounts, conversations, browsing data, and play records. Keep keys on the server, keep the Mac API on loopback, limit CORS to the site origins, back up the database and media, and report problems in private.

## License

BSMS Web is released under the [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE). The Browser engine files in `sj/vendor` come from 55GMS and keep their own AGPL-3.0 notice.

---

<div align="center">
  <p>Crafted with precision by <strong>Jellyfish Jelly</strong> & contributors.</p>
  <p>Copyright © 2026 Jellyfish Jelly. All rights reserved.</p>
</div>
