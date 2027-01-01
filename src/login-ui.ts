export function shouldOpenHostBrowser(
  hasWebUi: boolean,
  stdinIsTTY: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (hasWebUi) return false
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.CI) return false
  return stdinIsTTY
}
