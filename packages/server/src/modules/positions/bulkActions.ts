import { z } from 'zod'

import { requireWorkspaceId } from '../../lib/actor.ts'
import { AppError } from '../../lib/errors.ts'
import { MAX_ID_LENGTH, MAX_SHORT_TEXT_LENGTH } from '../../lib/fieldLimits.ts'
import type { BulkActionRegistry, BulkRecordOutcome } from '../../runtime/bulkActions.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import * as companyRepository from '../companies/repository.ts'
import type { PositionsService } from './service.ts'

/**
 * `positions.add_to_company`: a Position at one company for each person,
 * with one title. The title goes on the Position, never on the Person.
 *
 * A person who already holds any Position at the company is skipped, whatever
 * its title: the action links people to a company, and a second title there
 * is a single edit, not a bulk one.
 */

const ALREADY_AT_COMPANY: BulkRecordOutcome = { result: 'skipped', reason: 'already_at_company' }

const params = z.strictObject({
  company_id: z.string().min(1).max(MAX_ID_LENGTH),
  // Required: a Position is where a title lives.
  title: z.string().trim().min(1).max(MAX_SHORT_TEXT_LENGTH),
})

export function registerPositionsBulkActions(
  registry: BulkActionRegistry,
  db: Queryable,
  service: PositionsService,
): void {
  // Creates a Position, so it needs the position write scope as well as the person's.
  registry.action({
    key: 'positions.add_to_company',
    label: 'Add to company',
    targetTypes: ['person'],
    params,
    scope: 'write',
    extraScopes: ['positions:write'],
    destructive: false,
    // Once here, so an unknown company is one 404 at create, not a failure per person.
    check: async (actor, _targetType, input) => {
      const company = await companyRepository.findCompany(db, requireWorkspaceId(actor), input.company_id)

      if (company === undefined) throw AppError.notFound('Company not found')
    },
    run: async (actor, _targetType, personId, input) => {
      const filters = { personIds: [personId], companyIds: [input.company_id] }
      const existing = await service.list(actor, filters, { limit: '1' })

      if (existing.items.length > 0) return ALREADY_AT_COMPANY

      try {
        await service.create(actor, { personId, companyId: input.company_id, title: input.title })
      } catch (error: unknown) {
        // The same title was added by someone else since the read.
        if (error instanceof AppError && error.code === 'conflict') return ALREADY_AT_COMPANY

        throw error
      }

      return { result: 'succeeded' }
    },
  })
}
