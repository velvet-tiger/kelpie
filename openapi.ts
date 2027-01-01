/**
 * Writes `docs/openapi.json`, the OpenAPI document for the open-source
 * assembly: the core modules and the optional `ai` module.
 *
 * Run `npm run openapi:generate` after a change to a `/v1` route, a schema it
 * uses, or its description. A test in `packages/server` fails while the file
 * and the code differ. A running deployment serves its own document at
 * `GET /v1/openapi.json`, which also covers the modules it adds.
 *
 * Needs no database. The modules register against the one the tests use when
 * they have none: a real client that never connects.
 */

import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { createAiModule } from './packages/server/src/modules/ai/index.ts'
import { coreModules } from './packages/server/src/modules/core.ts'
import { describeApi } from './packages/server/src/openapiRouter.ts'
import { createTestApp } from './packages/server/src/testing/app.ts'

const outputPath = fileURLToPath(new URL('docs/openapi.json', import.meta.url))

const { contributions } = await createTestApp({
  modules: [...coreModules, createAiModule({ keyMode: 'workspace', providers: {} })],
})

writeFileSync(outputPath, `${JSON.stringify(describeApi(contributions), null, 2)}\n`)
process.stdout.write(`Wrote ${outputPath}\n`)
