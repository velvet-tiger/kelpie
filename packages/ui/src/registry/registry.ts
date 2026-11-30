import type { ComponentType } from 'react'

import type {
  AdminTab,
  AgentRunner,
  AuthMethod,
  PersonIntakeProvider,
  DashboardCard,
  ExtensibleAdminPage,
  ExtensibleRecordType,
  NavItem,
  NavSlot,
  RecordSidebarCard,
  RecordTab,
  RouteContribution,
  UserMenuItem,
} from './contributions.ts'
import { createOverrideStore } from './overridable.ts'
import type { Overridable, OverrideStore } from './overridable.ts'

/**
 * The build-time UI extension registry.
 *
 * Composition is build-time, like the server runtime: an assembly lists its UI
 * modules and this collects what they contribute. Nothing is loaded at runtime,
 * so the bundle contains exactly the modules the assembly named.
 *
 * There is no `requires` here, unlike the server runtime, because nothing about
 * a UI contribution depends on another module having registered first. Placement
 * within a slot is `order`, which is explicit and does not need a topological
 * sort to reason about.
 */

export interface UiModuleContext {
  nav(slot: NavSlot, item: NavItem): void
  route(route: RouteContribution): void
  recordTab(objectType: ExtensibleRecordType, tab: RecordTab): void
  recordSidebarCard(objectType: ExtensibleRecordType, card: RecordSidebarCard): void
  /** A tab on an admin page core owns, beside core's own tabs. */
  adminTab(page: ExtensibleAdminPage, tab: AdminTab): void
  dashboardCard(card: DashboardCard): void
  /** Another way to sign in, rendered beside the password form on `/login` and `/signup`. */
  authMethod(method: AuthMethod): void
  /** A row in the user menu, above Sign out. */
  userMenuItem(item: UserMenuItem): void
  /** The agent the Agent menu's Run button dispatches to. One per assembly. */
  agentRunner(runner: AgentRunner): void
  /** The wizard behind People's Add from notes. One per assembly. */
  personIntake(provider: PersonIntakeProvider): void
  /** Replaces a core component. Prefer a slot. */
  override<Props>(token: Overridable<Props>, component: ComponentType<Props>): void
}

export interface UiModule {
  readonly id: string
  register(context: UiModuleContext): void
}

/** Everything the registered modules contributed, ready for the shell to render. */
export interface UiExtensions {
  navItems(slot: NavSlot): readonly NavItem[]
  routes(): readonly RouteContribution[]
  recordTabs(objectType: ExtensibleRecordType): readonly RecordTab[]
  recordSidebarCards(objectType: ExtensibleRecordType): readonly RecordSidebarCard[]
  adminTabs(page: ExtensibleAdminPage): readonly AdminTab[]
  dashboardCards(): readonly DashboardCard[]
  authMethods(): readonly AuthMethod[]
  userMenuItems(): readonly UserMenuItem[]
  /** The registered runner, or `undefined` when no module provides one. */
  agentRunner(): AgentRunner | undefined
  /** The registered intake wizard, or `undefined` when no module provides one. */
  personIntake(): PersonIntakeProvider | undefined
  componentFor<Props>(token: Overridable<Props>): ComponentType<Props>
}

/** Anything unordered sorts after everything ordered, keeping its registration position. */
const UNORDERED = Number.MAX_SAFE_INTEGER

/**
 * Sorts slot contributions. Exported because the shell merges its own items into
 * the same slot and both sides have to agree on what `order` means.
 *
 * Stable, so two contributions with the same order keep their registration order
 * rather than swapping between builds.
 */
export function inSlotOrder<T extends { readonly order?: number }>(items: readonly T[]): readonly T[] {
  return [...items].sort((left, right) => (left.order ?? UNORDERED) - (right.order ?? UNORDERED))
}

interface Accumulator {
  agentRunner?: AgentRunner
  personIntake?: PersonIntakeProvider
  readonly nav: Map<NavSlot, NavItem[]>
  readonly routes: RouteContribution[]
  readonly recordTabs: Map<ExtensibleRecordType, RecordTab[]>
  readonly recordSidebarCards: Map<ExtensibleRecordType, RecordSidebarCard[]>
  readonly adminTabs: Map<ExtensibleAdminPage, AdminTab[]>
  readonly dashboardCards: DashboardCard[]
  readonly authMethods: AuthMethod[]
  readonly userMenuItems: UserMenuItem[]
  readonly overrides: OverrideStore
}

/** A module contributing under a name another module already used. Fails the build, like the server runtime. */
export class UiModuleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UiModuleError'
  }
}

function claim(taken: Set<string>, moduleId: string, what: string, id: string): void {
  const name = `${what}:${id}`

  if (taken.has(name)) {
    throw new UiModuleError(`module "${moduleId}" contributes ${what} "${id}", which is already taken`)
  }

  taken.add(name)
}

function pushInto<Key, Value>(map: Map<Key, Value[]>, key: Key, value: Value): void {
  const existing = map.get(key)

  if (existing === undefined) {
    map.set(key, [value])

    return
  }

  existing.push(value)
}

function createModuleContext(
  module: UiModule,
  accumulator: Accumulator,
  taken: Set<string>,
): UiModuleContext {
  return {
    nav(slot, item) {
      claim(taken, module.id, `nav.${slot}`, item.id)
      pushInto(accumulator.nav, slot, item)
    },

    route(route) {
      claim(taken, module.id, 'route', route.path)
      accumulator.routes.push(route)
    },

    recordTab(objectType, tab) {
      claim(taken, module.id, `record.tabs.${objectType}`, tab.id)
      pushInto(accumulator.recordTabs, objectType, tab)
    },

    recordSidebarCard(objectType, card) {
      claim(taken, module.id, `record.sidebar.${objectType}`, card.id)
      pushInto(accumulator.recordSidebarCards, objectType, card)
    },

    adminTab(page, tab) {
      claim(taken, module.id, `admin.tabs.${page}`, tab.id)
      pushInto(accumulator.adminTabs, page, tab)
    },

    dashboardCard(card) {
      claim(taken, module.id, 'dashboard.cards', card.id)
      accumulator.dashboardCards.push(card)
    },

    authMethod(method) {
      claim(taken, module.id, 'auth.methods', method.id)
      accumulator.authMethods.push(method)
    },

    userMenuItem(item) {
      claim(taken, module.id, 'user.menu', item.id)
      accumulator.userMenuItems.push(item)
    },

    agentRunner(runner) {
      // One button, one agent: a second runner would silently win or lose.
      if (accumulator.agentRunner !== undefined) {
        throw new UiModuleError(
          `module "${module.id}" contributes agent runner "${runner.id}", but "${accumulator.agentRunner.id}" is already registered`,
        )
      }

      accumulator.agentRunner = runner
    },

    personIntake(provider) {
      if (accumulator.personIntake !== undefined) {
        throw new UiModuleError(
          `module "${module.id}" contributes person intake "${provider.id}", but "${accumulator.personIntake.id}" is already registered`,
        )
      }

      accumulator.personIntake = provider
    },

    override(token, component) {
      if (accumulator.overrides.has(token.key)) {
        throw new UiModuleError(
          `module "${module.id}" overrides "${token.key}", which another module already replaced`,
        )
      }

      accumulator.overrides.set(token, component)
    },
  }
}

/**
 * @throws UiModuleError on a duplicate module id, or two modules claiming the
 *   same contribution. Both would otherwise surface as a React key collision or
 *   a silently discarded contribution, at runtime, in the browser.
 */
export function registerUiModules(modules: readonly UiModule[]): UiExtensions {
  const accumulator: Accumulator = {
    nav: new Map(),
    routes: [],
    recordTabs: new Map(),
    recordSidebarCards: new Map(),
    adminTabs: new Map(),
    dashboardCards: [],
    authMethods: [],
    userMenuItems: [],
    overrides: createOverrideStore(),
  }
  const taken = new Set<string>()
  const seenIds = new Set<string>()

  for (const module of modules) {
    if (seenIds.has(module.id)) {
      throw new UiModuleError(`two UI modules share the id "${module.id}"`)
    }

    seenIds.add(module.id)
    module.register(createModuleContext(module, accumulator, taken))
  }

  return {
    navItems: (slot) => inSlotOrder(accumulator.nav.get(slot) ?? []),
    routes: () => accumulator.routes,
    recordTabs: (objectType) => inSlotOrder(accumulator.recordTabs.get(objectType) ?? []),
    recordSidebarCards: (objectType) =>
      inSlotOrder(accumulator.recordSidebarCards.get(objectType) ?? []),
    adminTabs: (page) => inSlotOrder(accumulator.adminTabs.get(page) ?? []),
    dashboardCards: () => inSlotOrder(accumulator.dashboardCards),
    authMethods: () => inSlotOrder(accumulator.authMethods),
    userMenuItems: () => inSlotOrder(accumulator.userMenuItems),
    agentRunner: () => accumulator.agentRunner,
    personIntake: () => accumulator.personIntake,
    componentFor: (token) => accumulator.overrides.get(token),
  }
}

/**
 * The registry an assembly with no UI modules gets, and the default a component
 * tree without a provider sees.
 *
 * Every slot is empty and every overridable renders its core fallback, which is
 * the state core pages are required to look finished in.
 */
export const NO_UI_MODULES: UiExtensions = registerUiModules([])
