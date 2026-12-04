/** Host-side browser-opening policy for the OIDC login page. */
export function shouldOpenHostBrowser(
  hasWebUi: boolean,
  stdinIsTTY: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // A WebUI already has a browser; the client opens the page with window.open,
  // which is the only way the callback tab may close itself.
  if (hasWebUi) return false
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.CI) return false
  return stdinIsTTY
}
