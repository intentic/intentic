<!-- What single conversations may do beyond their role or area, still standing: one row per conversation, saying which
     one it is, whether it can still use any of it (an archived one cannot until it is brought back) and where to open it,
     with each thing it may do under it in plain words and taken back with one press. A turn already running keeps what it
     mounted; the conversation's next use runs without it. Above them, the yeses that name no conversation: policy lines
     allowed with a card's Always, approved hook sets, approved workspace extensions, and the secrets each managed stack
     may receive (granted here on a card or on the Deployments board). -->
<script setup lang="ts">
import { extensionIdOf, type ModelRoleContribution } from "@intentic/extension-manifest";
import type { ConversationGrantRevoke, GrantRevoke, OwnerGrant, StandingGrants } from "@intentic/sandbox-contract/schemas/standing-grants";
import type { StackGrant } from "@intentic/sandbox-contract/schemas/stack-grants";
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
import { useStandingGrants } from "./useStandingGrants";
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

type StandingConversation = StandingGrants["conversations"][number];

interface Item {
    readonly grant: GrantRevoke;
    readonly icon: IconName;
    readonly label: string;
    // The two that reach furthest (every request, a secret anywhere) wear the warning hue; the rest name one thing.
    readonly wide?: boolean;
    // How much it reaches and since when, at the row's end; who allowed it, and for what, is in its drawer.
    readonly meta?: string;
    readonly allowed?: string | undefined;
    // An extension approved to start agent runs: the jobs it declares, each on the setup it spends, under its row.
    readonly runs?: { readonly extension: string; readonly jobs: readonly ModelRoleContribution[] | undefined } | undefined;
    // The exact inventory a compact row stands for, read on demand instead of overwhelming every closed row.
    readonly details?: { readonly label?: string; readonly values: readonly string[]; readonly mono?: boolean };
}

// One open inventory is enough: opening another closes the first, so a long secret list never pushes the rest away.
const openOwner = ref<string>();
const line = (...parts: readonly (string | undefined)[]): string =>
    parts.filter((part): part is string => part !== undefined && part !== ``).join(` · `);

// The reader's own yes reads as "you": in a box with one owner every row would otherwise repeat their address.
const whoOf = (who: string): string => (who.toLowerCase() === user.value?.email?.toLowerCase() ? t(`needs.grants.you`) : who);

// Each yes as what the conversation may now do, in the order a person scans for the risky ones: the auto-approve mark,
// everything at once, unasked installs, secrets past their host guard, tools and credential requests that stopped asking,
// released secrets. None of them widens access: what a role withholds a conversation gets only by being switched to another role.
const itemsOf = (conversation: StandingConversation): readonly Item[] => {
    const at = (kind: ConversationGrantRevoke["kind"], what: string): ConversationGrantRevoke => ({
        conversationId: conversation.conversationId,
        kind,
        what,
    });
    return [
        // The auto-approve mark, put on from the conversation's card: wider than everything (hard rules, its subagents), so
        // it leads.
        ...(conversation.autoApprove
            ? [{ grant: at(`auto-approve`, ``), icon: `bolt` as const, label: t(`needs.grants.autoApprove`), wide: true }]
            : []),
        // Any permission card's "Allow everything in this conversation".
        ...(conversation.everything
            ? [{ grant: at(`everything`, ``), icon: `unlock` as const, label: t(`needs.grants.everything`), wide: true }]
            : []),
        // An install card's "Allow installs for this conversation": the one yes that names no single thing.
        ...(conversation.installs ? [{ grant: at(`install`, ``), icon: `box` as const, label: t(`needs.grants.installs`) }] : []),
        // A host guard card's "Allow <secret> anywhere in this conversation".
        ...conversation.secrets.map((what) => ({
            grant: at(`secret`, what),
            icon: `key` as const,
            label: t(`needs.grants.secret`, { what }),
            wide: true,
        })),
        // A permission card's "Don't ask again for <tool>", where the runtime keeps no such yes itself.
        // compat(daemon<1.470.0): StandingGrants.conversations[].tools is absent from an older sandbox, which kept those for the turn.
        ...(conversation.tools ?? []).map((what) => ({ grant: at(`tool`, what), icon: `wrench` as const, label: t(`needs.grants.tool`, { what }) })),
        // A credential gateway card's "Allow requests like this with <name> in this conversation", in the card's words.
        // The rule's identity alone does not say whose rule it is, so the take-back names the capability too.
        ...conversation.rules.map((pass) => ({
            grant: { ...at(`rule`, pass.rule), capability: pass.capability },
            icon: `shield` as const,
            label: t(`needs.grants.rule`, { what: pass.said }),
        })),
        ...conversation.releases.map((release) => ({
            grant: at(`release`, release.subject),
            icon: `lock` as const,
            label: t(`needs.grants.release`, { what: release.subject, who: whoOf(release.approvedBy), when: timeAgo(release.at, { days: true }) }),
        })),
    ];
};

// One owner-wide yes in words, with what makes it a take-back of its own: the policy line itself, the hook set's digest,
// the extension's id.
const ownerItemOf = (grant: OwnerGrant): Item => {
    if (grant.kind === `command-policy`) {
        return {
            grant: { kind: grant.kind, what: grant.line },
            icon: `shield`,
            label: t(`needs.grants.commandPolicy`, { what: grant.line }),
            meta: timeAgo(grant.at, { days: true }),
            allowed: grant.by === undefined ? undefined : t(`needs.grants.allowedBy`, { who: whoOf(grant.by), when: timeAgo(grant.at, { days: true }) }),
        };
    }
    if (grant.kind === `hook-set`) {
        return {
            grant: { kind: grant.kind, what: grant.digest },
            icon: `wrench`,
            label: t(`needs.grants.hookSet`),
            meta: line(t(`needs.grants.hookCount`, { count: grant.hooks.length }), timeAgo(grant.at, { days: true })),
            details: { values: grant.hooks },
        };
    }
    // Starting agent runs leads its powers, since it is the one that spends the owner's subscriptions, and its jobs sit
    // under the row once the extension's manifest is read.
    const installed = extensions.value.find((extension) => extension.id === grant.id || extensionIdOf(extension.manifest) === grant.id);
    const powers = [...grant.powers.filter(isAgentRunsPower), ...grant.powers.filter((power) => !isAgentRunsPower(power))];
    const runs =
        installed !== undefined && grant.powers.some(isAgentRunsPower)
            ? { extension: extensionIdOf(installed.manifest), jobs: installed.manifest.contributes?.modelRoles }
            : undefined;
    return {
        grant: { kind: grant.kind, what: grant.id },
        icon: `box`,
        label: grant.id,
        runs,
        meta: line(
            powers.length === 0 ? undefined : t(`needs.grants.powerCount`, { count: powers.length }),
            timeAgo(grant.at, { days: true }),
        ),
        details: powers.length === 0 ? undefined : { label: t(`needs.grants.extensionPowers`), values: powers },
    };
};

// A managed stack let receive secrets on one computer. All of it goes at once, as the board's own take-back does.
const stackItemOf = (stack: StackGrant): Item => {
    const when = timeAgo(Date.parse(stack.grantedAt), { days: true });
    return {
        grant: { kind: `stack`, repo: stack.repo, stack: stack.stack, device: stack.device },
        icon: `key`,
        label: t(`needs.grants.stack`, { stack: stack.stack, device: stack.device }),
        meta: line(t(`needs.grants.secretCount`, { count: stack.secrets.length }), when),
        allowed: line(stack.repo, stack.grantedBy === undefined ? undefined : t(`needs.grants.allowedBy`, { who: whoOf(stack.grantedBy), when })),
        details: { label: t(`needs.grants.secretNames`), values: stack.secrets, mono: true },
    };
};

const ownerItems = computed(() => [...ownerWide.value.map(ownerItemOf), ...stacks.value.map(stackItemOf)]);

// Which records this sandbox could not read, in words: none of those stands until the file is fixed.
const KIND_WORDS = { "command-policy": `commandPolicy`, "hook-set": `hookSet`, extension: `extension` } as const;
const unreadableWhat = computed(() => unreadable.value.map((kind) => t(`needs.grants.kind.${KIND_WORDS[kind]}`)).join(`, `));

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
// Who last allowed something here and when, on the name.
const lastAllowed = (conversation: StandingConversation): string | undefined =>
    conversation.by !== undefined && conversation.updatedAt !== undefined
        ? t(`needs.grants.lastAllowed`, { who: whoOf(conversation.by), when: timeAgo(conversation.updatedAt, { days: true }) })
        : undefined;

// Live conversations first, as the daemon ordered them (the one a person just allowed leads); archived ones after,
// since what they hold applies to nothing until they are brought back.
const RANK = { live: 0, unknown: 1, archived: 2 } as const satisfies Record<Standing["kind"], number>;
const rows = computed(() =>
    conversations.value
        .map((conversation) => {
            const standing = standingOf(conversation.conversationId);
            const agent = agentById(conversation.conversationId);
            return {
                conversation,
                standing,
                title: agent === undefined ? t(`needs.grants.untitled`) : agentDisplayTitle(agent),
                line: lineOf(standing),
                allowed: lastAllowed(conversation),
                items: itemsOf(conversation),
            };
        })
        .toSorted((left, right) => RANK[left.standing.kind] - RANK[right.standing.kind]),
);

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

// Each taking-back is the grant's, in the operations ledger: one in flight holds its own row's press wherever the list
// is drawn again, and a refusal is still said there. The newest refusal is the one under the list.
const ops = useOperations(`needs/grants`);
const keyOf = (grant: GrantRevoke): string => {
    if (`conversationId` in grant) {
        return `${grant.conversationId}/${grant.kind}/${grant.capability ?? ``}/${grant.what}`;
    }
    return `everywhere/${grant.kind}/${grant.kind === `stack` ? `${grant.repo}/${grant.stack}@${grant.device}` : grant.what}`;
};
const allKey = (conversationId: string): string => `${conversationId}/*`;
const allBusy = (conversationId: string): boolean => ops.at(allKey(conversationId))?.state === `running`;
const busyOn = (grant: GrantRevoke): boolean =>
    ops.at(keyOf(grant))?.state === `running` || (`conversationId` in grant && allBusy(grant.conversationId));
const notice = computed(() => ops.all.value.findLast((operation) => operation.state === `failed`)?.failure);
const takeBack = async (item: Item): Promise<void> => {
    ops.dismiss(keyOf(item.grant));
    await ops.run(keyOf(item.grant), {
        what: t(`needs.grants.takingBack`, { what: item.label }),
        failed: t(`needs.grants.couldNotTakeBack`),
        // The line leaving the list says it was taken.
        quiet: true,
        task: async () => {
            await revoke.mutateAsync(item.grant);
        },
    });
};
// Every yes one conversation holds, one at a time: a refusal stops there, and what was already taken stays taken.
const takeBackAll = async (conversationId: string, title: string, items: readonly Item[]): Promise<void> => {
    ops.dismiss(allKey(conversationId));
    await ops.run(allKey(conversationId), {
        what: t(`needs.grants.takingBackAll`, { title }),
        failed: t(`needs.grants.couldNotTakeBack`),
        quiet: true,
        task: async () => {
            for (const item of items) {
                await revoke.mutateAsync(item.grant);
            }
        },
    });
};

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
                ><Notice tone="warning" size="sm">{{ t(`needs.grants.unreadable`, { what: unreadableWhat }) }}</Notice></RowNote
            >
            <DisclosureRow
                v-for="item in ownerItems"
                :key="keyOf(item.grant)"
                :icon="item.icon"
                :disabled="item.details === undefined && item.runs === undefined && item.allowed === undefined"
                :open="openOwner === keyOf(item.grant)"
                body="drawer"
                controls="under"
                @update:open="(open: boolean) => (openOwner = open ? keyOf(item.grant) : undefined)"
            >
                <template #title>
                    <span class="break-words">{{ item.label }}</span>
                </template>
                <template v-if="item.meta !== undefined" #meta>{{ item.meta }}</template>
                <template #control>
                    <Button
                        :label="t(`ui.action.revoke`)"
                        size="small"
                        tier="quiet"
                        tone="danger"
                        :disabled="busyOn(item.grant)"
                        @click="takeBack(item)"
                    />
                </template>
                <template #below>
                    <div class="flex flex-col gap-4">
                        <div v-if="item.details !== undefined">
                            <h4 v-if="item.details.label !== undefined" class="mb-2 text-xs font-medium text-muted">{{ item.details.label }}</h4>
                            <ul v-if="item.details.mono" class="grid grid-cols-1 gap-x-6 gap-y-2 @2xl:grid-cols-2">
                                <li
                                    v-for="value in item.details.values"
                                    :key="value"
                                    class="min-w-0 font-mono text-xs leading-5 text-content [overflow-wrap:anywhere]"
                                >
                                    {{ value }}
                                </li>
                            </ul>
                            <ul v-else class="ms-4 flex list-disc flex-col gap-1.5 text-xs leading-5 text-muted marker:text-subtle">
                                <li v-for="value in item.details.values" :key="value" class="ps-1 [overflow-wrap:anywhere]">{{ value }}</li>
                            </ul>
                        </div>
                        <component
                            :is="agentRunJobs"
                            v-if="item.runs !== undefined && agentRunJobs !== undefined"
                            class="text-2xs"
                            :extension="item.runs.extension"
                            :jobs="item.runs.jobs"
                        />
                        <p v-if="item.allowed !== undefined" class="m-0 block text-2xs text-subtle first-letter:uppercase">{{ item.allowed }}</p>
                    </div>
                </template>
            </DisclosureRow>
        </RowGroup>
        <RowGroup v-if="rows.length > 0" :label="t(`needs.grants.title`)">
            <template #info>
                <ConversationGrantsExplainer />
            </template>
            <Row v-for="row in rows" :key="row.conversation.conversationId" icon="comments" :title="row.title" :description="row.line" indent>
                <!-- An archived conversation's name steps back, since nothing under it is in use; its Revoke presses do not,
                     since clearing what it still holds is the one thing left to do about it. -->
                <template #title>
                    <span :class="row.standing.kind === `archived` ? `text-muted` : ``">{{ row.title }}</span>
                </template>
                <template v-if="row.allowed !== undefined" #hint><HintFacts :title="row.title" :facts="[{ icon: `user`, text: row.allowed }]" /></template>
                <template v-if="row.standing.kind === `live`" #meta>{{ row.standing.status }}</template>
                <template #control>
                    <Button
                        v-if="row.standing.kind !== `unknown`"
                        size="small"
                        tier="quiet"
                        :as="RouterLink"
                        :to="pageOf(row.conversation.conversationId)"
                    >
                        {{ t(`ui.action.open`) }}
                        <Icon name="arrow-up-right" class="text-2xs" />
                    </Button>
                    <Button
                        v-if="row.items.length > 1"
                        :label="t(`needs.grants.takeBackAll`)"
                        size="small"
                        tier="quiet"
                        tone="danger"
                        :disabled="allBusy(row.conversation.conversationId)"
                        @click="takeBackAll(row.conversation.conversationId, row.title, row.items)"
                    />
                </template>
                <template #below>
                    <ul class="flex flex-col" :aria-label="t(`needs.grants.itemsOf`, { title: row.title })">
                        <li v-for="item in row.items" :key="keyOf(item.grant)" class="flex items-center gap-2 py-0.5">
                            <Icon :name="item.icon" class="shrink-0 text-2xs" :class="item.wide ? `text-warning` : `text-subtle`" />
                            <span class="min-w-0 flex-1 break-words text-xs text-content">{{ item.label }}</span>
                            <Button
                                :label="t(`ui.action.revoke`)"
                                size="small"
                                tier="quiet"
                                tone="danger"
                                class="shrink-0"
                                :disabled="busyOn(item.grant)"
                                @click="takeBack(item)"
                            />
                        </li>
                    </ul>
                </template>
            </Row>
            <RowNote v-if="notice" variant="block"><Notice :of="notice" /></RowNote>
        </RowGroup>
    </div>
</template>
