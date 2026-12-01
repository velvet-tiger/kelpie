import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { z } from 'zod'

/**
 * The `@kelpie/server` package version, read from its own `package.json`.
 *
 * `src/` and `dist/` sit at the same depth under the package root, so one
 * relative path works for the TypeScript source and the built output. npm
 * always ships `package.json`, so a published install has it too.
 *
 * Read once at load. A missing or malformed version throws, because a client
 * shows this string when it lists the MCP connection and a guessed value would
 * mislead whoever reads it.
 */

const packageJsonPath = fileURLToPath(new URL('../package.json', import.meta.url))

const packageJsonSchema = z.object({
  name: z.literal('@kelpie/server'),
  version: z.string().min(1),
})

/** Thrown when the package's own `package.json` cannot be read or holds no version. */
export class PackageVersionError extends Error {
  constructor(path: string, reason: string) {
    super(`Could not read the @kelpie/server version from ${path}: ${reason}`)
    this.name = 'PackageVersionError'
  }
}

/**
 * @param path The `package.json` to read. Defaults to this package's own.
 * @returns The `version` field.
 * @throws PackageVersionError if the file cannot be read, is not JSON, or is not
 *   the `@kelpie/server` manifest with a version.
 */
export function readPackageVersion(path: string = packageJsonPath): string {
  let raw: string

  try {
    raw = readFileSync(path, 'utf8')
  } catch (error: unknown) {
    throw new PackageVersionError(path, error instanceof Error ? error.message : String(error))
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(raw)
  } catch (error: unknown) {
    throw new PackageVersionError(path, error instanceof Error ? error.message : String(error))
  }

  const result = packageJsonSchema.safeParse(parsed)

  if (!result.success) {
    throw new PackageVersionError(path, result.error.message)
  }

  return result.data.version
}

export const SERVER_VERSION: string = readPackageVersion()
