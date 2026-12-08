# BSMS Web Developer Portal

A UI prototype of the internal developer workspace, rebuilt to match the main BSMS Web page:
Patrick Hand, near-black surfaces, `#BB001E` accents, glass navigation and reveal sections.

## Files
- `index.html` — sign-in screen, portal shell, deployment popup, inline GitHub Octicons sprite
- `portal.css` — site-matching styles
- `portal.js` — sample data, sign-in, deployment simulation and history popup

## What it does
- Shows a made-up sign-in screen first (email + password, password reveal, "Continue with GitHub",
  forgot-password help). Any email and any password of four characters or more sign you in.
  The avatar opens the account panel, where you can sign out again.
- Main page, in order: hero, **your branch cards**, then **the deployment limits card**.
- Each branch card deploys that branch, opens its GitHub tree, and has **View history**, which opens
  the deployments popup already filtered to that branch.
- **Recent deployments** (hero, nav and branches toolbar) opens the same history in a wide popup with
  branch chips, status filters with counts, and a per-record build-output detail view.
- Runs a simulated deployment (validate → queue → build → deploy → ready) with sample build output,
  a cancel path and a failure path.
- Enforces the portal rules locally: one commit cannot be deployed twice, and the per-developer
  hourly / daily / weekly rolling limits block a new attempt when full.

## What it is not
Still a prototype. There is no authentication, no session, no branch-assignment source, no Vercel API
call and no build runner. Every branch, commit and counter is sample data held in `portal.js`, and the
sign-in accepts anything on purpose. A production version must verify credentials, re-check the
developer's branch access, limits and duplicate commits on a server before calling Vercel.
