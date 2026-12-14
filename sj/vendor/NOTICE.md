# Bundled proxy code

The files in this folder are third-party code. They are not written by BSMS Web.

| File | Comes from | Licence |
|---|---|---|
| `vendor-core.js`, `vendor-core.wasm`, `vendor-frame.js`, `vendor-page.js`, `vendor-worker.js`, `vendor-util.js` | [55gms/assets](https://github.com/55gms/assets), pinned commit `bfac352da7d391bcb68e867ca5e55f20ea2b0fb7`, folder `lib/`. These are patched Scramjet 2 builds. | AGPL-3.0 |
| `vendor-net.js` | `@mercuryworkshop/epoxy-transport` 3.0.1 `dist/index.js` (same file 55GMS serves at `/assets/lib/vendor-net.js`) | AGPL-3.0 |

`sj/runtime.js` is adapted from `55GMS/static/assets/js/frame-runtime.js`, and
`sj/sw.js` from `55GMS/static/sw.js` (both AGPL-3.0). `sj/page.js`,
`sj/index.html` and the Wisp mount in `mac-api/server.js` are BSMS Web code,
written to match how [Interstellar](https://github.com/UseInterstellar)
mounts its Wisp server.

BSMS Web as a whole is licensed under AGPL-3.0-only, which these files require.

To update the bundles, copy new files from a newer pinned commit of
`55gms/assets` and change the `CDN_BASE` note in `sj/runtime.js` if the file
names change. Do not edit the vendor files by hand.
