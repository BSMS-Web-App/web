/*
 * BSMS Web Browser service origin.
 *
 * The Browser proxy runs inside the Mac-hosted BSMS Web API. That API is served
 * at api.bsms-web.com; the site's shared dev-api host forwards other paths back
 * to the website, so it cannot carry Browser traffic.
 */
window.BSMS_BROWSER_ORIGIN = String(
  window.BSMS_BROWSER_ORIGIN ||
  'https://api.bsms-web.com'
).replace(/\/+$/, '');
