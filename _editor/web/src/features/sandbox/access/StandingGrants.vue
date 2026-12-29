<!-- What agents may do unasked, still standing (the daemon's grants/grants.ts), each in plain words and taken back with one
     press. First the yeses that name no conversation; then one row per conversation, saying which one it is, whether it can
     still use any of it (an archived one cannot until it is brought back) and where to open it. A turn already running
     keeps what it mounted; the next use runs without it. -->
<script setup lang="ts">
import { extensionIdOf } from "@intentic/extension-manifest";
import { saysServer } from "@intentic/sandbox-contract/schemas/approvals";
import type { StandingGrant } from "@intentic/sandbox-contract/schemas/standing-grants";
import { Button, DisclosureRow, type IconName, Notice, Row, RowGroup, RowNote, timeAgo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { useAuth } from "../../../client/auth/useAuth";
import { useOperations } from "../../../workbench/operations/operations";
import { agentDisplayTitle, agentStatusMeta } from "../../../models/agent-status/agentStatus-meta";
import { useAgents } from "../../../models/fleet/useAgents";
import HintFacts from "../../../components/hint/HintFacts.vue";
import ConversationGrantsExplainer from "./explainers/ConversationGrantsExplainer.vue";
import SandboxGrantsExplainer from "./explainers/SandboxGrantsExplainer.vue";
import { type StandingConversation, useStandingGrants } from "./useStandingGrants";
import { useExtensions } from "../../../models/extensions/useExtensions";
import { AGENT_RUN_JOBS, isAgentRunsPower } from "../../../models/jobs/agentRunJobs";
import { here, page } from "../../../lib/routes/links";

const t = useT();

const { conversations, ownerWide, stacks, revoke, unreadable } = useStandingGrants();
// The approved extensions' manifests, for the jobs one approved to start agent runs declares.
const { extensions } = useExtensions();
// The list those jobs are drawn in, each on the setup it will spend (filled by the sandbox hub).
const agentRunJobs = inject(AGENT_RUN_JOBS, undefined);
const { fleet, agentById, loadArchived, archiveLoading } = useAgents();
const { user } = useAuth();

interface Kind {
    readonly icon: IconName;
    // Its words; without any, a yes is called what it names.
    readonly says?: (named: Readonly<Record<`what` | `stack` | `device` | `who` | `when`, string | undefined>>, covers: readonly string[]) => string;
    // The ones that reach furthest (every request, a secret anywhere) wear the warning hue; the rest name one thing.
    readonly wide?: true;
    // Of a yes to many: how many, at the row's end, and what the list of them in its drawer is called.
    readonly count?: (covers: readonly string[]) => string;
    readonly covers?: () => string;
    readonly mono?: true;
}

// Every kind of yes, the ones that reach furthest first, which is their order under a conversation. A kind this editor does
// not know is listed too, before those it can place, and taken back like any other.
const KINDS = new Map<string, Kind>([
    [`auto-approve`, { icon: `bolt`, says: () => t(`needs.grants.autoApprove`), wide: true }],
    [`everything`, { icon: `unlock`, says: () => t(`needs.grants.everything`), wide: true }],
    [`install`, { icon: `box`, says: () => t(`needs.grants.installs`) }],
    [`secret`, { icon: `key`, says: (named) => t(`needs.grants.secret`, named), wide: true }],
    [`tool`, { icon: `wrench`, says: (named) => t(`needs.grants.tool`, named) }],
    [`rule`, { icon: `shield`, says: (named) => t(`needs.grants.rule`, named) }],
    [`release`, { icon: `lock`, says: (named) => t(`needs.grants.release`, named) }],
    [`command-policy`, { icon: `shield`, says: (named) => t(`needs.grants.commandPolicy`, named) }],
    [
        `hook-set`,
        {
            icon: `wrench`,
            says: (_, covers) => (!covers.some(saysServer) ? t(`needs.grants.hookSet`) : covers.every(saysServer) ? t(`needs.grants.serverSet`) : t(`needs.grants.hooksAndServers`)),
            count: (covers) => {
                const servers = covers.filter(saysServer).length;
                const hooks = covers.length - servers;
                return line(hooks === 0 ? undefined : t(`needs.grants.hookCount`, { count: hooks }), servers === 0 ? undefined : t(`needs.grants.serverCount`, { count: servers }));
            },
        },
    ],
    [`extension`, { icon: `box`, count: ({ length: count }) => t(`needs.grants.powerCount`, { count }), covers: () => t(`needs.grants.extensionPowers`) }],
    [
        `stack`,
        {
            icon: `key`,
            says: (named) => t(`needs.grants.stack`, named),
            count: ({ length: count }) => t(`needs.grants.secretCount`, { count }),
            covers: () => t(`needs.grants.secretNames`),
            mono: true,
        },
    ],
]);
const UNKNOWN: Kind = { icon: `check` };
const ORDER = [...KINDS.keys()];

const line = (...parts: readonly (string | undefined)[]): string => parts.filter((part) => part !== undefined && part !== ``).join(` · `);

// The reader's own yes reads as "you": in a box with one owner every row would otherwise repeat their address.
const whoOf = (who: string): string => (who.toLowerCase() === user.value?.email?.toLowerCase() ? t(`needs.grants.you`) : who);

// The jobs an extension approved to start agent runs declares, each on the setup it spends, once its manifest is read.
const runsOf = ({ what }: StandingGrant) => {
    const installed = extensions.value.find((extension) => extension.id === what || extensionIdOf(extension.manifest) === what);
    return installed === undefined ? undefined : { extension: extensionIdOf(installed.manifest), jobs: installed.manifest.contributes?.modelRoles };
};

const itemOf = (yes: StandingGrant) => {
    const kind = KINDS.get(yes.kind) ?? UNKNOWN;
    const what = yes.said ?? yes.what;
    const who = yes.by === undefined ? undefined : whoOf(yes.by);
    const when = timeAgo(yes.at, { days: true });
    // Starting agent runs leads an extension's powers, since it is the one that spends the owner's subscriptions.
    const covers = (yes.covers ?? []).toSorted((left, right) => Number(isAgentRunsPower(right)) - Number(isAgentRunsPower(left)));
    return {
        yes,
        kind,
        covers,
        label: kind.says?.({ what, stack: yes.stack, device: yes.device, who, when }, covers) ?? what ?? yes.kind,
        // How much it reaches and since when, at the row's end; who allowed it, and for what, is in its drawer.
        meta: line(covers.length === 0 ? undefined : kind.count?.(covers), when),
        allowed: line(yes.repo, who === undefined ? undefined : t(`needs.grants.allowedBy`, { who, when })),
        runs: covers.some(isAgentRunsPower) ? runsOf(yes) : undefined,
    };
};
type Item = ReturnType<typeof itemOf>;

const ownerItems = computed(() => [...ownerWide.value, ...stacks.value].map(itemOf));
// One open inventory is enough: opening another closes the first, so a long secret list never pushes the rest away.
const openOwner = ref<string>();

// Where the conversation stands, which decides whether any of this can still be used: a live one uses it on its next
// turn, an archived one only if somebody brings it back, and one that is on neither list cannot be opened from here.
type Standing =
    | { readonly kind: `live`; readonly status: string }
    | { readonly kind: `archived`; readonly at: number | undefined }
    | { readonly kind: `unknown` };

const standingOf = (conversationId: string): Standing => {
    const agent = agentById(conversationId);
    if (agent === undefined) {
        return { kind: `unknown` };
    }
    // The fleet's half wins: a conversation brought back keeps its archive entry until the archive is read again.
    const live = fleet.value.some((candidate) => candidate.id === conversationId);
    return live ? { kind: `live`, status: agentStatusMeta(agent.status).label } : { kind: `archived`, at: agent.archivedAt };
};

// The line under a conversation's name, only where it changes what the yeses under it are worth: put away, or nowhere to
// be found.
const lineOf = (standing: Standing): string | undefined => {
    if (standing.kind === `archived`) {
        return standing.at === undefined ? t(`needs.grants.archived`) : t(`needs.grants.archivedAt`, { when: timeAgo(standing.at, { days: true }) });
    }
    if (standing.kind === `unknown`) {
        // Still being looked up in the archive, or the lookup could not say: nothing is claimed either way.
        return archiveLoading.value ? undefined : t(`needs.grants.notFound`);
    }
    return undefined;
};

// Live conversations first, as the daemon ordered them (the one a person just allowed leads); archived ones after,
// since what they hold applies to nothing until they are brought back.
const RANK = { live: 0, unknown: 1, archived: 2 } as const satisfies Record<Standing["kind"], number>;
const rowOf = ({ conversationId, yeses }: StandingConversation) => {
    const standing = standingOf(conversationId);
    const agent = agentById(conversationId);
    // Who last allowed something here and when, on the name.
    const last = yeses.find((yes) => yes.by !== undefined);
    return {
        conversationId,
        standing,
        title: agent === undefined ? t(`needs.grants.untitled`) : agentDisplayTitle(agent),
        line: lineOf(standing),
        allowed: last?.by === undefined ? undefined : t(`needs.grants.lastAllowed`, { who: whoOf(last.by), when: timeAgo(last.at, { days: true }) }),
        items: yeses.toSorted((left, right) => ORDER.indexOf(left.kind) - ORDER.indexOf(right.kind)).map(itemOf),
    };
};
const rows = computed(() => conversations.value.map(rowOf).toSorted((left, right) => RANK[left.standing.kind] - RANK[right.standing.kind]));

// A conversation the live roster does not hold may be archived: the archive is read once something here needs it, so
// such a row can say it is put away rather than leave the reader guessing whether it still runs.
watch(
    () => conversations.value.some((conversation) => agentById(conversation.conversationId) === undefined),
    (missing) => {
        if (missing) {
            void loadArchived();
        }
    },
    { immediate: true },
);

// Each taking-back is the yes's, in the operations ledger: one in flight holds its own row's press wherever the list is
// drawn again, and a refusal is said at the row it was about. (2026-12-27) It was said once, under the conversations: with
// none of those listed, a refused revoke of a sandbox-wide yes said nothing.
const ops = useOperations(`needs/grants`);
const allKey = (conversationId: string): string => `${conversationId}/*`;
const running = (key: string): boolean => ops.at(key)?.state === `running`;
const busyOn = ({ yes }: Item): boolean => running(yes.id) || (yes.conversationId !== undefined && running(allKey(yes.conversationId)));
const refusalOf = (key: string) => ops.at(key)?.failure;
const takeBack = async (key: string, what: string, items: readonly Item[]): Promise<void> => {
    ops.dismiss(key);
    await ops.run(key, {
        what,
        failed: t(`needs.grants.couldNotTakeBack`),
        // The line leaving the list says it was taken.
        quiet: true,
        // One at a time: a refusal stops there, and what was already taken stays taken.
        task: async () => {
            for (const { yes } of items) {
                await revoke.mutateAsync(yes);
            }
        },
    });
};
const takeBackOne = (item: Item): Promise<void> => takeBack(item.yes.id, t(`needs.grants.takingBack`, { what: item.label }), [item]);

// The conversation's own page, which opens an archived one too: its transcript and its work are kept there.
const pageOf = (conversationId: string): string => here(page.agent(conversationId));
</script>

<template>
    <!-- Its sections stacked here at the page's rhythm, so whatever mounts it cannot leave two headers touching. -->
    <div class="flex flex-col gap-6">
        <!-- Draws nothing while nothing stands, as the other machine doors do. The yeses that name no conversation come first:
             each reaches every conversation at once. -->
        <RowGroup v-if="ownerItems.length > 0 || unreadable.length > 0" :label="t(`needs.grants.ownerWideTitle`)">
            <!-- When a revoke takes effect is how the list works, not news about it, so it sits behind the (i). -->
            <template #info>
                <SandboxGrantsExplainer />
            </template>
            <RowNote v-if="unreadable.length > 0" variant="block"
                ><Notice tone="warning" size="sm">{{ t(`needs.grants.unreadable`) }}</Notice></RowNote
            >
            <template v-for="item in ownerItems" :key="item.yes.id">
                <DisclosureRow
                    :icon="item.kind.icon"
                    :disabled="item.covers.length === 0 && item.allowed === ``"
                    :open="openOwner === item.yes.id"
                    body="drawer"
                    controls="under"
                    @update:open="(open: boolean) => (openOwner = open ? item.yes.id : undefined)"
                >
                    <template #title>
                        <span class="break-words">{{ item.label }}</span>
                    </template>
                    <template #meta>{{ item.meta }}</template>
                    <template #control>
                        <Button :label="t(`ui.action.revoke`)" size="small" tier="quiet" tone="danger" :disabled="busyOn(item)" @click="takeBackOne(item)" />
                    </template>
                    <template #below>
                        <div class="flex flex-col gap-4">
                            <div v-if="item.covers.length > 0">
                                <h4 v-if="item.kind.covers !== undefined" class="mb-2 text-xs font-medium text-muted">{{ item.kind.covers() }}</h4>
                                <ul v-if="item.kind.mono" class="grid grid-cols-1 gap-x-6 gap-y-2 @2xl:grid-cols-2">
                                    <li
                                        v-for="value in item.covers"
                                        :key="value"
                                        class="min-w-0 font-mono text-xs leading-5 text-content [overflow-wrap:anywhere]"
                                    >
                                        {{ value }}
                                    </li>
                                </ul>
                                <ul v-else class="ms-4 flex list-disc flex-col gap-1.5 text-xs leading-5 text-muted marker:text-subtle">
                                    <li v-for="value in item.covers" :key="value" class="ps-1 [overflow-wrap:anywhere]">{{ value }}</li>
                                </ul>
                            </div>
                            <component
                                :is="agentRunJobs"
                                v-if="item.runs !== undefined && agentRunJobs !== undefined"
                                class="text-2xs"
                                :extension="item.runs.extension"
                                :jobs="item.runs.jobs"
                            />
                            <p v-if="item.allowed !== ``" class="m-0 block text-2xs text-subtle first-letter:uppercase">{{ item.allowed }}</p>
                        </div>
                    </template>
                </DisclosureRow>
                <RowNote v-if="refusalOf(item.yes.id)" variant="block"><Notice :of="refusalOf(item.yes.id)" /></RowNote>
            </template>
        </RowGroup>
        <RowGroup v-if="rows.length > 0" :label="t(`needs.grants.title`)">
            <template #info>
                <ConversationGrantsExplainer />
            </template>
            <Row v-for="row in rows" :key="row.conversationId" icon="comments" :title="row.title" :description="row.line" indent>
                <!-- An archived conversation's name steps back, since nothing under it is in use; its Revoke presses do not,
                     since clearing what it still holds is the one thing left to do about it. -->
                <template #title>
                    <span :class="row.standing.kind === `archived` ? `text-muted` : ``">{{ row.title }}</span>
                </template>
                <template v-if="row.allowed !== undefined" #hint><HintFacts :title="row.title" :facts="[{ icon: `user`, text: row.allowed }]" /></template>
                <template v-if="row.standing.kind === `live`" #meta>{{ row.standing.status }}</template>
                <template #control>
                    <Button v-if="row.standing.kind !== `unknown`" size="small" tier="quiet" :as="RouterLink" :to="pageOf(row.conversationId)">
                        {{ t(`ui.action.open`) }}
                        <Icon name="arrow-up-right" class="text-2xs" />
                    </Button>
                    <Button
                        v-if="row.items.length > 1"
                        :label="t(`needs.grants.takeBackAll`)"
                        size="small"
                        tier="quiet"
                        tone="danger"
                        :disabled="running(allKey(row.conversationId))"
                        @click="takeBack(allKey(row.conversationId), t(`needs.grants.takingBackAll`, { title: row.title }), row.items)"
                    />
                </template>
                <template #below>
                    <div class="flex flex-col gap-2">
                        <ul class="flex flex-col" :aria-label="t(`needs.grants.itemsOf`, { title: row.title })">
                            <li v-for="item in row.items" :key="item.yes.id">
                                <div class="flex items-center gap-2 py-0.5">
                                    <Icon :name="item.kind.icon" class="shrink-0 text-2xs" :class="item.kind.wide ? `text-warning` : `text-subtle`" />
                                    <span class="min-w-0 flex-1 break-words text-xs text-content">{{ item.label }}</span>
                                    <Button
                                        :label="t(`ui.action.revoke`)"
                                        size="small"
                                        tier="quiet"
                                        tone="danger"
                                        class="shrink-0"
                                        :disabled="busyOn(item)"
                                        @click="takeBackOne(item)"
                                    />
                                </div>
                                <Notice v-if="refusalOf(item.yes.id)" :of="refusalOf(item.yes.id)" class="my-1" />
                            </li>
                        </ul>
                        <Notice v-if="refusalOf(allKey(row.conversationId))" :of="refusalOf(allKey(row.conversationId))" />
                    </div>
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
