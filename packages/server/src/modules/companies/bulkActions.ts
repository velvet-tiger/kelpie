import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import { setFieldAction } from '../bulkActionTargets.ts'
import { updateBody } from './routes.ts'
import type { CompaniesService } from './service.ts'

/**
 * Bulk actions on companies. Each sets one field through the companies
 * service's own update. The params are the update body's own fields.
 */
export function registerCompaniesBulkActions(registry: BulkActionRegistry, service: CompaniesService): void {
  registry.action(
    setFieldAction({
      key: 'companies.set_stage',
      label: 'Set stage',
      targetType: 'company',
      params: updateBody.pick({ stage: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (company, params) => company.stage === params.stage,
      write: (actor, id, params) => service.update(actor, id, { stage: params.stage }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'companies.set_account_type',
      label: 'Set account type',
      targetType: 'company',
      params: updateBody.pick({ account_type: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (company, params) => company.accountType === params.account_type,
      write: (actor, id, params) => service.update(actor, id, { accountType: params.account_type }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'companies.set_icp_fit',
      label: 'Set ICP fit',
      targetType: 'company',
      params: updateBody.pick({ icp_fit: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (company, params) => company.icpFit === params.icp_fit,
      write: (actor, id, params) => service.update(actor, id, { icpFit: params.icp_fit }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'companies.set_industry',
      label: 'Set industry',
      targetType: 'company',
      // Null clears it, as on a single edit.
      params: updateBody.pick({ industry: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (company, params) => company.industry === params.industry,
      write: (actor, id, params) => service.update(actor, id, { industry: params.industry }),
    }),
  )
}
