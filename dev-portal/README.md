# BSMS Web Developer Portal

A UI prototype of the internal developer workspace, rebuilt to match the main BSMS Web page:
Patrick Hand, near-black surfaces, `#BB001E` accents, glass navigation and reveal sections.

## Files
- `index.html` — sign-in screen, portal shell, deployment popup, inline GitHub Octicons sprite
- `portal.css` — site-matching styles
- `portal.js` — sample data, sign-in, deployment simulation and history popup

## What it does
- Signs in with a single **Continue with GitHub** button and a simulated write-access check on
  BSMS-Web-App/web (authorise → read account → check permissions → confirm push access). Only a
  write-capable account reaches the branch list. The avatar opens the account panel, where you can
  sign out again.
- Main page, in order: hero, **your branch cards**, then **the deployment limits card**.
- Each branch card deploys that branch, opens its GitHub tree, and has **View history**, which opens
  the deployments popup already filtered to that branch.
- **Recent deployments** (hero, nav and branches toolbar) opens the same history in a wide popup with
  branch chips, status filters with counts, and a per-record build-output detail view.
- Runs a simulated deployment with a live status line (icon, stage word, percentage, progress bar)
  and sample build output, then a "Deployment succeeded" screen with a checkmark and a link to the
  branch's preview site. Cancel and failure paths included.
- Enforces the portal rules locally: one commit cannot be deployed twice, and the per-developer
  hourly / daily / weekly rolling limits block a new attempt when full.

## What it is not
The page still runs on sample data. There is no branch-assignment source and no build runner. The
sign-in button and the deploy button do not call the server API yet; they simulate the flow. Wiring
them to the endpoints below is the next step.

## Server API
The endpoints are in `api/portal/`. They keep every key on the server and never return a GitHub or
Vercel token to the browser.

| Endpoint | Method | Does |
| --- | --- | --- |
| `/api/portal/auth-start` | GET | Sends the browser to GitHub with a one-time state cookie |
| `/api/portal/auth-callback` | GET | Exchanges the code, reads `permissions.push` on BSMS-Web-App/web, sets the session |
| `/api/portal/session` | GET | Tells the page who is signed in |
| `/api/portal/logout` | POST | Clears the session cookie |
| `/api/portal/branches` | GET | Branch list with the latest commit of each branch, limited to the assigned branches |
| `/api/portal/deployments` | GET | Deployment list and the weekly allowance |
| `/api/portal/deploy` | POST | Starts a preview deployment for `{ "ref": "dev8" }` |
| `/api/portal/deployment?id=` | GET | One deployment, to follow a build to the end |

The session is a signed and encrypted cookie. It holds the GitHub login, the avatar and the
GitHub token, and it expires after 8 hours. Sign-out clears it.

### Assigned branches
`lib/portal-access.js` holds the only developer logins and the branches each one may use. A login
that is not listed gets `403 NOT_ASSIGNED` from `/api/portal/branches`, and a deploy for a branch
that is not assigned gets `403 BRANCH_NOT_ASSIGNED`. The deployment list is filtered the same way.

| GitHub login | Branches |
| --- | --- |
| `JellyfishJelly13` | All |
| `ticklepickle42` | `dev3`, `dev5` |
| `JustRedBacon` | `dev4`, `dev6` |

### Setup
1. Create a GitHub OAuth app. Set **Authorization callback URL** to the matching host, for example
   `https://dev8.bsms-web.com/api/portal/auth-callback`. Copy the client id and secret.
2. Create a Vercel token with deploy rights on the `bsms-web` project.
3. Add these variables to the Vercel project (Settings → Environment Variables) and to your local
   `.env`:
   `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `PORTAL_SESSION_SECRET` (32+ random characters),
   `GITHUB_OAUTH_REDIRECT_URL` (must match the callback URL exactly), `VERCEL_API_TOKEN`,
   `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID`, `VERCEL_REPO_ID`, `VERCEL_PROJECT_NAME`,
   `PORTAL_WEEKLY_LIMIT` (default 25). See `.env.example`.
4. Redeploy. A missing key makes the endpoint answer `503` with `PORTAL_NOT_CONFIGURED` or
   `VERCEL_NOT_CONFIGURED`; it never falls back to sample data.

The production host and a preview host need different callback URLs. Use a second OAuth app for the
preview host, or set `GITHUB_OAUTH_REDIRECT_URL` to the host you test with.

### Production only
`/api/portal/deploy` answers `403 PRODUCTION_ONLY` unless the request runs on the production
deployment (`VERCEL_ENV=production`). A preview build of the portal therefore cannot start
deployments. `PORTAL_ALLOW_PREVIEW=1` opens it on a preview build for testing only.

The portal itself is served on `dev.bsms-web.com`, which points at the production deployment and
redirects `/` to `/dev-portal/`.
