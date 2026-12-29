import { notifyLevelOf, tookPart } from "@intentic/sandbox-contract/schemas/agent-people";
import type { NotifyLevel } from "@intentic/sandbox-contract/schemas/agents";
import { t } from "@intentic/ui/i18n";
import { computed, shallowRef } from "vue";
import { startOperation } from "../../../workbench/operations/operations";
import { unregistered } from "../../agent-status/agentStatus-standing";
import { agentWork } from "../agentActions";
import type { FleetAgent } from "../useAgents-fleet";

// WHAT STAYS SET FOR ONE CONVERSATION: what of it reaches the reader, whether it asks before it goes ahead, whether its
// permission cards are answered for them, and which AI accounts it may run on. Each is a departure from an answer the
// sandbox gives everywhere (Settings ▸ Notifications, Guardrails, AI accounts), read far more often than changed. They
// were four rows of the agent's menu until 2026-12-29, between the presses it is opened for; the menu has one row now,
// leading to the dialog that holds them (features/agents/settings/ConversationSettingsDialog.vue), and this says which of
// them there are for an agent and a reader.

const PROCEED_ROUTE = `agents.proceed` as const;
const AUTO_APPROVE_ROUTE = `agents.autoApprove` as const;
const AVOID_ACCOUNT_ROUTE = `agents.avoidAccount` as const;
const NOTIFY_ROUTE = `agents.notify` as const;
const BUNDLE_ROUTE = `GET /fleet/{handle}/bundle` as const;
export type SettingsRoute = typeof PROCEED_ROUTE | typeof AUTO_APPROVE_ROUTE | typeof AVOID_ACCOUNT_ROUTE | typeof NOTIFY_ROUTE | typeof BUNDLE_ROUTE;

/** An AI account as the dialog names it. */
export interface MenuAccount {
    readonly key: string;
    readonly label: string;
}

/** What the reader and the sandbox say of it, which `useAgentMenu` reads for every surface. */
export interface SettingsFacts {
    // The agent is this sandbox's, so writes through the active daemon's roster reach it.
    readonly here: boolean;
    // Whether the daemon serves a route and lets this reader through it (supportsRoute && useAccess.can).
    readonly may: (route: SettingsRoute) => boolean;
    // The signed-in reader's address.
    readonly me?: string | undefined;
    // The sandbox's own answer to whether a turn goes ahead without asking (the guardrails' `agents.questions`).
    readonly proceedsByDefault?: boolean;
    // The AI accounts the agent's turns choose between (menuAccounts.ts), each under the key its list names it by.
    readonly accounts?: (agent: FleetAgent) => readonly MenuAccount[];
    // An agent on this computer itself, outside every sandbox, which has no hard rules or subagents of a sandbox's.
    readonly computer?: boolean;
    // The cards selected together with this one (the panes a Ctrl or Shift click opened): auto-approve goes to them all.
    readonly selected?: readonly FleetAgent[];
}

/** Each of them as it stands, and absent where it is not this reader's to set. */
export interface ConversationSettings {
    // What reaches the reader, and what does with nothing chosen: everything of a session they took part in, else nothing.
    readonly notify?: { readonly level: NotifyLevel; readonly fallback: NotifyLevel };
    // Whether its turns go ahead on their own recommendation, whether that is its own answer, and the sandbox's.
    readonly proceed?: { readonly on: boolean; readonly own: boolean; readonly sandbox: boolean };
    // The auto-approve mark, and the cards it is put on or taken off together.
    readonly autoApprove?: { readonly on: boolean; readonly inherited: boolean; readonly ids: readonly string[] };
    // Its provider's accounts, only where there is a choice to make, or one already made.
    readonly accounts?: readonly (MenuAccount & { readonly used: boolean })[];
    // Its record and the sandbox's log lines about it, for a report of a fault.
    readonly bundle: boolean;
}

const togetherWith = (agent: FleetAgent, selected: readonly FleetAgent[]): readonly string[] =>
    selected.length > 1 && selected.some((card) => card.id === agent.id) ? selected.map((card) => card.id) : [agent.id];

const accountsOf = (agent: FleetAgent, facts: SettingsFacts): ConversationSettings["accounts"] => {
    const kept = agent.avoidAccounts ?? [];
    const accounts = facts.accounts?.(agent) ?? [];
    return accounts.length < 2 && kept.length === 0 ? undefined : accounts.map((account) => ({ ...account, used: !kept.includes(account.key) }));
};

/** What there is to set for `agent`; undefined with nothing, which leaves the menu's row out. */
export const conversationSettingsOf = (agent: FleetAgent, facts: SettingsFacts): ConversationSettings | undefined => {
    // Another sandbox's roster is not written from here: its card opens there, where its menu has this.
    if (!facts.here || unregistered(agent.status)) {
        return undefined;
    }
    const { me } = facts;
    const bundle = facts.may(BUNDLE_ROUTE);
    // One filed away starts no turn for the rest to hold in.
    const live = agent.archivedAt === undefined;
    const sandbox = facts.proceedsByDefault === true;
    const settings: ConversationSettings = {
        ...(me !== undefined && facts.may(NOTIFY_ROUTE)
            ? { notify: { level: notifyLevelOf(agent, me), fallback: tookPart(agent, me) ? `all` : `none` } }
            : {}),
        ...(live && facts.may(PROCEED_ROUTE)
            ? { proceed: { on: agent.proceedWithoutAsking ?? sandbox, own: agent.proceedWithoutAsking !== undefined, sandbox } }
            : {}),
        ...(live && facts.may(AUTO_APPROVE_ROUTE)
            ? {
                  autoApprove: {
                      on: agent.autoApprove !== undefined,
                      inherited: agent.autoApprove === `inherited`,
                      ids: togetherWith(agent, facts.selected ?? []),
                  },
              }
            : {}),
        ...(live && facts.may(AVOID_ACCOUNT_ROUTE) ? { accounts: accountsOf(agent, facts) } : {}),
        bundle,
    };
    return bundle || Object.values(settings).some((each) => typeof each === `object`) ? settings : undefined;
};

/** What is written for a level pressed: the default clears the answer rather than freezing a copy of it. */
export const notifyAnswer = ({ fallback }: NonNullable<ConversationSettings["notify"]>, level: NotifyLevel): NotifyLevel | null =>
    level === fallback ? null : level;

/** The same for going ahead: choosing the sandbox's own answer follows the sandbox again. */
export const proceedAnswer = ({ sandbox }: NonNullable<ConversationSettings["proceed"]>, on: boolean): boolean | null => (on === sandbox ? null : on);

/** The auto-approve press: the mark moving is the answer, a refusal a receipt. */
export const pressAutoApprove = (write: (ids: readonly string[], on: boolean) => Promise<void>, ids: readonly string[], on: boolean): void => {
    void startOperation(`${agentWork(ids[0] ?? ``)}/auto-approve`, {
        what: t(`agents.autoApprove.label`),
        quiet: true,
        failed: t(`agents.autoApprove.failed`),
        task: () => write(ids, on),
    });
};

/** Which conversation's settings are open, and the cards that were selected with it. */
export interface ConversationSettingsAsk {
    readonly id: string;
    readonly sandboxId: string | undefined;
    readonly selected: readonly string[];
}

// The window's one such dialog, asked for by any agent's menu and drawn by the shell, as Share is (shareLinkAsk.ts).
const asked = shallowRef<ConversationSettingsAsk>();
export const conversationSettingsAsk = computed(() => asked.value);
export const askConversationSettings = (agent: FleetAgent, selected: readonly FleetAgent[] = []): void => {
    asked.value = { id: agent.id, sandboxId: agent.sandboxId, selected: selected.map((card) => card.id) };
};
export const closeConversationSettings = (): void => {
    asked.value = undefined;
};
