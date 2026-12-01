import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import serverPackage from '../package.json' with { type: 'json' }
import { PackageVersionError, SERVER_VERSION, readPackageVersion } from './version.ts'

describe('readPackageVersion', () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'kelpie-version-'))
  })

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  function manifest(contents: string): string {
    const path = join(directory, 'package.json')
    writeFileSync(path, contents)
    return path
  }

  it('reads this package version by default', () => {
    expect(SERVER_VERSION).toBe(serverPackage.version)
    expect(readPackageVersion()).toBe(serverPackage.version)
  })

  it('returns the version of a @kelpie/server manifest', () => {
    expect(readPackageVersion(manifest('{"name":"@kelpie/server","version":"1.2.3"}'))).toBe('1.2.3')
  })

  it('refuses a missing file', () => {
    expect(() => readPackageVersion(join(directory, 'absent.json'))).toThrow(PackageVersionError)
  })

  it('refuses a file that is not JSON', () => {
    expect(() => readPackageVersion(manifest('not json'))).toThrow(PackageVersionError)
  })

  it('refuses a manifest with no version', () => {
    expect(() => readPackageVersion(manifest('{"name":"@kelpie/server"}'))).toThrow(PackageVersionError)
  })

  it('refuses another package manifest', () => {
    expect(() => readPackageVersion(manifest('{"name":"@kelpie/ui","version":"1.2.3"}'))).toThrow(PackageVersionError)
  })
})
