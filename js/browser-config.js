/*
 * BSMS Web Browser service origin.
 *
 * The Browser proxy runs inside the BSMS Web API, so the Browser page talks to
 * the same host as the rest of the site's API calls.
 */
window.BSMS_BROWSER_ORIGIN = String(
  window.BSMS_BROWSER_ORIGIN ||
  window.BSMS_API_ORIGIN ||
  'https://dev-api.bsms-web.com'
).replace(/\/+$/, '');
