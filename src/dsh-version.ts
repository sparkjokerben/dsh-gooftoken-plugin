/** Resolve the running DSH version from its install anchor when the launcher did not set DSH_VERSION. */
import { readFileSync } from 'node:fs'

interface ProfileContextLike {
  installAnchor?: unknown
}

export function resolveDshVersion(ctx: unknown, env: NodeJS.ProcessEnv = process.env): string {
  const envVersion = env.DSH_VERSION?.trim()
  if (envVersion) return envVersion
  try {
    const profile = (ctx as { get?: (name: string) => unknown } | undefined)?.get?.('profileContext') as ProfileContextLike | undefined
    if (typeof profile?.installAnchor === 'string') {
      const manifest = JSON.parse(readFileSync(profile.installAnchor, 'utf8')) as { version?: unknown }
      if (typeof manifest.version === 'string' && manifest.version.trim()) return manifest.version.trim()
    }
  } catch {
    // Missing or unreadable anchor falls back to the neutral value.
  }
  return 'unknown'
}
