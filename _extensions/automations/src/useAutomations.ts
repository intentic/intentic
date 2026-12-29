import { sandboxScopeGuard } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { Automation, AutomationSummary, SenderSeen, WatchSource } from "@intentic/sandbox-contract/schemas/automations";
import { asZone, localZone, UTC, type Zone } from "@intentic/sandbox-contract/time";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed, type Ref } from "vue";
import { automationsAttention, automationsQuery } from "./attention";
import { host } from "./host";
import { t } from "./i18n.js";
import { sharedRead } from "./sharedRead";

// Who has written to a listener source, admitted or not, for the sender rules picker: offered by name, stored by id.
// Fetched only while a form on that source is open, and re-read on open rather than pushed: the daemon writes this on
// every inbound message, and a live key would refetch every browser per Discord message for a list nobody has up.
const NO_SENDERS: readonly SenderSeen[] = [];

export function useSenders(provider: Ref<string>, enabled: Ref<boolean>) {
    const api = host();
    const { query } = api.sandbox.query({
        queryKey: computed(() => api.sandbox.readKey(`automations.senders`, { provider: provider.value })),
        queryFn: () => api.sandbox.rpc.automations.senders({ provider: provider.value }),
        enabled: computed(() => enabled.value && provider.value !== ``),
    });
    return { senders: computed<readonly SenderSeen[]>(() => query.data.value?.senders ?? NO_SENDERS) };
}

// The sandbox's automations manifest (.intentic/config/automations.json) via the daemon's /automations routes. `save`
// upserts by id; `setEnabled` uses its own route so toggling a row can't discard fields. requireApproval wakes belong
// to the Approvals page, not here.

// Event automation's webhook URL, including its daemon-minted token, for pasting into GitHub/Sentry etc. The token
// isn't on the record; the daemon attaches it only for a maintainer or owner, so a viewer's list renders none.
export const webhookUrl = (automation: AutomationSummary): string | undefined => {
    const base = host().sandbox.origin();
    if (automation.trigger.kind !== `event` || base === undefined || automation.webhookToken === undefined) {
        return undefined;
    }
    return `${base}/automations/${encodeURIComponent(automation.id)}/fire?token=${encodeURIComponent(automation.webhookToken)}`;
};

// A Visitor chat's embed snippet, and which sites have loaded its widget, are the visitor-chat extension's (2026-11-26,
// this view's install dialog until then): this view opens that extension's install panel by its command, the way one
// extension shows another's panel. Rejects when no extension answers it (switched off, or a sandbox from before).
const VISITOR_CHAT_INSTALL = `visitor-chat.install`;

export const isVisitorChat = (automation: AutomationSummary): boolean => automation.trigger.kind === `listener` && automation.trigger.provider === `webchat`;

// A one-time wake that has already fired. The daemon switches it off AS it fires, so off-plus-a-moment-in-the-past is
// the spent state; without this, a reminder delivered and a reminder cancelled are the same grey row.
export const isSpent = ({ trigger, enabled }: AutomationSummary): boolean => trigger.kind === `once` && !enabled && trigger.at <= Date.now();

export const openVisitorChatInstall = async (automationId: string): Promise<void> => {
    await host().commands.execute(VISITOR_CHAT_INSTALL, automationId);
};

// One source checked now, nothing saved or remembered: the composer's "Check now", so the owner reads what a watch would
// see before arming it. A mutation, not a query: it reaches the registry, GitHub or the page on every press, and only on
// a press.
export function useWatchCheck() {
    const api = host();
    return useMutation({ mutationFn: (source: WatchSource) => api.sandbox.rpc.automations.check({ source }) });
}

// The conversations an automation can continue, newest first, for the target picker and for naming the one a row
// continues. Read only while something on screen names a conversation target; the board's own push is the shell's, not
// an extension's, so this is a plain read that goes stale politely.
const NO_CONVERSATIONS: readonly AgentSummary[] = [];
const CONVERSATIONS_STALE_MS = 30_000;

export function useConversations(enabled: Ref<boolean>) {
    const api = host();
    const { query } = api.sandbox.query({
        // The fleet's own entry: the shell reads `agents.list` too, so this asks nothing new while the board is open.
        queryKey: api.sandbox.readKey(`agents.list`),
        queryFn: () => api.sandbox.rpc.agents.list(),
        select: (answer): readonly AgentSummary[] => answer.agents.toSorted((a, b) => b.updatedAt - a.updatedAt),
        enabled,
        staleTime: CONVERSATIONS_STALE_MS,
    });
    const conversations = computed<readonly AgentSummary[]>(() => query.data.value ?? NO_CONVERSATIONS);
    return {
        conversations,
        // Whether the list has answered once, so a conversation missing from it reads as gone, not as still loading.
        fetched: computed(() => query.isFetched.value),
        // What to call one: its title, else its id, which is also what an archived or deleted one is left with.
        titleOf: (id: string): string => conversations.value.find((conversation) => conversation.id === id)?.title ?? id,
    };
}

// The people whose assistants an automation can wake, the sandbox's owner first, and what to call one's: the reader's own is
// known only for the owner, since nothing tells an extension who is reading but their tier. The roster is Full access's to
// read; for anyone below, an assistant is named by the address the automation holds.
const NO_PEOPLE: readonly string[] = [];

export function useAssistants(enabled: Ref<boolean>) {
    const api = host();
    const { query } = api.sandbox.query({
        queryKey: api.sandbox.readKey(`members.list`),
        queryFn: () => api.sandbox.rpc.members.list(),
        select: (roster): readonly string[] => [...new Set([...(roster.owner === undefined ? [] : [roster.owner]), ...roster.members.map((member) => member.email)])],
        enabled: computed(() => enabled.value && (api.sandbox.tier() === `owner` || api.sandbox.tier() === `maintainer`)),
    });
    const people = computed<readonly string[]>(() => query.data.value ?? NO_PEOPLE);
    return {
        people,
        assistantOf: (person: string): string =>
            api.sandbox.tier() === `owner` && person === people.value[0] ? t(`axes.yourAssistant`) : t(`axes.assistantOf`, { person }),
    };
}

/**
 * The clock this sandbox's schedules are set by, for every surface here that shows or edits one. Read from the daemon
 * rather than from `Intl.DateTimeFormat()`, which answers the READER's zone: the two agree for the owner sitting at
 * their own machine and diverge for everyone else — a colleague opening the workspace from another country, a phone in
 * an airport — and it is the daemon's answer that decides when anything actually fires.
 * UTC while the settings read is in flight, which is also the daemon's own fallback, so the screen never briefly shows
 * a zone nothing would fire in. Shared by the page with its rows (sharedRead.ts).
 */
export const { share: shareSandboxZone, use: useSandboxZone } = sharedRead(`sandbox zone`, () => {
    const api = host();
    const { query } = api.sandbox.query({
        // The sandbox settings' own entry, which the daemon's settings push refreshes when the zone is changed.
        queryKey: api.sandbox.readKey(`settings.get`),
        queryFn: () => api.sandbox.rpc.settings.get(),
        select: (settings): string => settings.timezone ?? ``,
    });
    return computed<Zone>(() => asZone(query.data.value) ?? UTC);
});

/** The reader's own clock, which each ask works out anew (half a millisecond): read once for a page's rows. */
export const { share: shareReaderZone, use: useReaderZone } = sharedRead(`reader zone`, () => ({ zone: localZone() }));

/**
 * What to call the conversation or the person an automation wakes, for the rows that name one: each list is read only while
 * its switch is on, the page's when any of its automations names one and a lone row's when that row does.
 */
export const { share: shareTargetNames, use: useTargetNames } = sharedRead(`target names`, (conversation: Ref<boolean>, assistant: Ref<boolean>) => ({
    titleOf: useConversations(conversation).titleOf,
    assistantOf: useAssistants(assistant).assistantOf,
}));

export function useAutomations() {
    const api = host();
    const queryClient = useQueryClient();
    const list = automationsQuery();

    const { query, loaded } = api.sandbox.query({
        ...list,
        select: (answer): AutomationSummary[] => answer.automations,
    });
    // The tile's badge reads the list on its own poll, in a queue with every other extension's; a press here hands it the
    // page's own answer, so the number leaves the tile and the page together (it stood two to three seconds longer, 2026-12-29).
    const invalidate = async (): Promise<void> => {
        const inScope = sandboxScopeGuard();
        automationsAttention.refresh();
        await queryClient.invalidateQueries({ queryKey: list.queryKey });
        const answer = queryClient.getQueryData<Awaited<ReturnType<typeof list.queryFn>>>(list.queryKey);
        if (answer !== undefined && inScope()) {
            automationsAttention.state.value = answer.automations;
        }
    };

    const save = useMutation({
        mutationFn: (automation: Automation) => api.sandbox.rpc.automations.upsert(automation),
        onSuccess: invalidate,
    });
    const setEnabled = useMutation({
        mutationFn: (input: { id: string; enabled: boolean }) => api.sandbox.rpc.automations.setEnabled(input),
        onSuccess: invalidate,
    });
    const remove = useMutation({
        mutationFn: (id: string) => api.sandbox.rpc.automations.remove({ id }),
        onSuccess: invalidate,
    });
    // A fresh webhook token (or intake key), the old one retired at once; the list re-reads to show the new URL.
    const rotateToken = useMutation({
        mutationFn: (id: string) => api.sandbox.rpc.automations.rotateToken({ id }),
        onSuccess: invalidate,
    });
    // Fires now without waiting for cron, webhook, or a Discord mention. The daemon acks immediately and runs detached,
    // so success means "started", not "finished"; the outcome lands in the run ledger, whose write wakes the badge's read
    // of this same list (attention.ts), so the row shows it without a timer here.
    const run = useMutation({
        mutationFn: (id: string) => api.sandbox.rpc.automations.run({ id }),
        onSuccess: invalidate,
    });
    return {
        automations: computed<AutomationSummary[]>(() => query.data.value ?? []),
        loaded,
        save,
        setEnabled,
        remove,
        rotateToken,
        run,
    };
}
