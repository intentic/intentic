<script setup lang="ts">
import {
    AnchoredOverlay,
    Button,
    CopyButton,
    DisclosureRow,
    FilterBar,
    formatDateTime,
    Icon,
    type IconName,
    InfoHint,
    ListFill,
    Notice,
    type NoticeModel,
    SectionHeader,
    SegmentedControl,
    StatusBadge,
    type Tip,
    toneInk,
    ui,
    useRemembered,
} from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { formatClock, formatTimestamp } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { agentById } from "../../../models/fleet/useAgents-fleet";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import {
    actionFilters,
    actionIcon,
    actionTitle,
    actorLine,
    actorShort,
    type AuditEntry,
    byDay,
    conversationOf,
    detailLines,
    entryActor,
    type ExportPreset,
    exportSpan,
    presetDays,
    runOf,
    toEntries,
    verdictLine,
} from "./auditRows";
import AuditRecordsOutline from "./AuditRecordsOutline.vue";
import { downloadAudit, useAuditLog, useAuditStatus, useAuditVerify } from "./useAudit";
import { here, page } from "../../../lib/routes/links";

// Security & changes, the audit trail, for the owner and maintainers: a part of Records, after Agent runs, since it answers
// "who changed this, and when" for people. It was Activity's last part from 2026-10-17 to 2026-12-20. The records alone:
// how they are kept (how long, whether reads are recorded, where a copy goes) is Keeping's (retention/AuditKeeping.vue),
// since 2026-10-17, when its second part, "How it is kept", moved there beside the period. The hub draws the way there
// under the records (SandboxHub.vue), as Activity draws its records' ways to their settings.
//
// The records open on the list itself. Whether the trail is intact, whether a copy leaves the sandbox, and a period to
// download sit on one line above it, each a word and a tone with its reasons behind a hover or a press: until 2026-10-15
// they were two explanatory groups, and a reader met 470px of prose before the first record. A broken chain is the one
// state said in full above the list, since it is the one a reader must not miss. Rows are one line, say what happened
// ("Access granted", not the subject alone), fall under the day they were written, and fold a press the daemon wrote
// twice in a moment into one row.

const t = useT();
const route = useRoute();
const router = useRouter();

const titleOf = (conversationId: string): string | undefined => agentById(conversationId)?.title;

type ChipTone = `success` | `warning` | `danger` | `neutral`;

/* ---- Whether the record is intact ---- */

const { verdict, error: verifyError, isChecking, recheck } = useAuditVerify();
const verdictText = computed(() => (verdict.value === undefined ? undefined : verdictLine(verdict.value)));
const status = useAuditStatus();

// The tag's one word; the sentence, how the seals work and what they cannot do are in the card behind it.
// A problem wears its tone's own mark (the tag's default), so it reads as one by shape as well as hue; a trail being
// read or found whole wears the shield.
const integrity = computed<{ readonly tone: ChipTone; readonly icon?: IconName; readonly label: string }>(() => {
    if (verifyError.value !== undefined) {
        return { tone: `warning`, label: t(`sandbox.sandboxAudit.integrityUnknown`) };
    }
    if (verdict.value === undefined) {
        return { tone: `neutral`, icon: `shield`, label: t(`sandbox.sandboxAudit.integrityChecking`) };
    }
    return verdict.value.broken === undefined
        ? { tone: `success`, icon: `shield`, label: t(`sandbox.sandboxAudit.integrityIntact`) }
        : { tone: `danger`, label: t(`sandbox.sandboxAudit.integrityBroken`) };
});

/* ---- Whether a copy leaves ---- */

const { settings } = useSandboxSettings();
// How the trail is kept, every setting of it, is Keeping's Advanced side (AuditKeeping.vue); the chip below lands on that
// card, which opens Advanced for the visit.
const retentionPage = (): string => here(page.sandboxSettings(`retention`, { hash: `setting-retention-audit` }));

// Whether a copy leaves the sandbox at all: the one copy nobody inside can change, so the records say when there is none.
const forwarded = computed(() => settings.value !== undefined && settings.value.audit.forwardUrl !== ``);

// The outside copy as a chip beside the integrity tag: pressing it opens the settings it is made of, on Keeping. Why
// it matters is the integrity card's last line; the chip's own card says only how the sending goes. Absent until the
// settings are read, and for a forwarded trail until the daemon has said how the sending goes.
const outsideCopy = computed<{ readonly tone: ChipTone; readonly label: string; readonly tip: Tip } | undefined>(() => {
    if (settings.value === undefined) {
        return undefined;
    }
    const title = t(`sandbox.sandboxAudit.outsideTitle`);
    if (!forwarded.value) {
        return { tone: `neutral`, label: t(`sandbox.sandboxAudit.outsideNone`), tip: { title, note: t(`sandbox.sandboxAudit.outsideNoneNote`) } };
    }
    const forwarding = status.value?.forwarding;
    if (forwarding === undefined) {
        return undefined;
    }
    const waiting = [{ label: t(`sandbox.sandboxAudit.outsideWaiting`), value: forwarding.pending }];
    if (forwarding.lastError !== undefined) {
        return { tone: `danger`, label: t(`sandbox.sandboxAudit.outsideFailing`), tip: { title, tone: `danger`, rows: waiting, note: forwarding.lastError } };
    }
    return forwarding.pending > 0
        ? {
              tone: `warning`,
              label: t(`sandbox.sandboxAudit.outsidePending`, { count: forwarding.pending }, forwarding.pending),
              tip: { title, tone: `warning`, rows: waiting },
          }
        : { tone: `success`, label: t(`sandbox.sandboxAudit.outsideSent`), tip: { title, tone: `success`, note: t(`sandbox.sandboxAudit.forwardUpToDate`) } };
});

/* ---- A period to download ---- */

const downloadOpen = ref(false);
const downloadTrigger = ref<HTMLElement>();
const PRESETS: readonly { readonly value: ExportPreset; readonly label: () => string }[] = [
    { value: `thisMonth`, label: () => t(`sandbox.sandboxAudit.presetThisMonth`) },
    { value: `lastMonth`, label: () => t(`sandbox.sandboxAudit.presetLastMonth`) },
    { value: `last30`, label: () => t(`sandbox.sandboxAudit.presetLast30`) },
];
const opening = presetDays(`thisMonth`, new Date());
const exportFrom = ref(opening.from);
const exportTo = ref(opening.to);
// Which preset the two fields spell right now, so its chip stays lit until a date is picked by hand.
const activePreset = computed(() =>
    PRESETS.find(({ value }) => {
        const days = presetDays(value, new Date());
        return days.from === exportFrom.value && days.to === exportTo.value;
    })?.value,
);
const pickPreset = (preset: ExportPreset): void => {
    const days = presetDays(preset, new Date());
    exportFrom.value = days.from;
    exportTo.value = days.to;
};
const exporting = ref(false);
const exportNotice = ref<NoticeModel>();
const runExport = async (): Promise<void> => {
    const span = exportSpan(exportFrom.value, exportTo.value);
    if (span === undefined) {
        exportNotice.value = { tone: `warning`, title: t(`sandbox.sandboxAudit.exportBadPeriod`) };
        return;
    }
    exporting.value = true;
    exportNotice.value = undefined;
    try {
        const count = await downloadAudit(span.from, span.to);
        if (count === 0) {
            exportNotice.value = { tone: `info`, title: t(`sandbox.sandboxAudit.exportEmpty`) };
        } else {
            downloadOpen.value = false;
        }
    } catch (err) {
        exportNotice.value = noticeFrom(err, t(`sandbox.sandboxAudit.exportFailed`));
    } finally {
        exporting.value = false;
    }
};

/* ---- The records ---- */

const actorQuery = useRemembered(`audit.actor`, ``, `filter`);
const actionFilter = useRemembered(`audit.action`, ``, `filter`);
const filtering = computed(() => actorQuery.value.trim() !== `` || actionFilter.value !== ``);
const clearFilters = (): void => {
    actorQuery.value = ``;
    actionFilter.value = ``;
};
// One run's records, where its row in Agent runs sent the reader here. The run is the whole question then: the filters
// kept from an earlier visit are neither drawn nor applied, or they would hide records the link promised.
const run = computed(() => runOf(route.query));
const runTitle = computed(() => {
    const title = run.value === undefined ? undefined : titleOf(run.value.conversation);
    return title === undefined ? t(`sandbox.sandboxAudit.runUnnamed`) : t(`sandbox.sandboxAudit.runOf`, { title });
});
const showAll = (): void => void router.push({ query: { ...route.query, agent: undefined, from: undefined, to: undefined } });
const filters = computed(() =>
    run.value === undefined
        ? { actor: actorQuery.value.trim(), action: actionFilter.value === `` ? undefined : actionFilter.value }
        : { actor: run.value.conversation, from: run.value.from, to: run.value.to },
);
const { records, error: listError, retry, isLoading, hasOlder, loadingOlder, loadOlder } = useAuditLog(filters);
const days = computed(() => byDay(toEntries(records.value)));

const opened = ref<string>();
const outcomeBadge = (entry: AuditEntry): { label: string; variant: `danger` | `warning` } | undefined => {
    if (entry.outcome === `refused`) {
        return { label: t(`sandbox.sandboxAudit.refused`), variant: `warning` };
    }
    return entry.outcome === `failed` ? { label: t(`sandbox.sandboxAudit.failed`), variant: `danger` } : undefined;
};
// A row that stands for several records says so, and what the drawer will show.
const burstTip = (entry: AuditEntry): Tip => ({
    title: t(`sandbox.sandboxAudit.burstTitle`),
    note: t(`sandbox.sandboxAudit.burstNote`, { count: entry.records.length }, entry.records.length),
});
const rowTone = (entry: AuditEntry): `default` | `warning` | `danger` => {
    if (entry.outcome === `refused`) {
        return `warning`;
    }
    return entry.outcome === `failed` ? `danger` : `default`;
};
</script>

<template>
    <div class="flex flex-col gap-4">
        <!-- One line: the trail's state and its download, each a word with its reasons behind it. -->
        <div class="flex flex-wrap items-center gap-2">
            <span class="inline-flex items-center gap-0.5">
                <InfoHint :label="t(`sandbox.sandboxAudit.integrityTitle`)">
                    <template #trigger>
                        <StatusBadge :variant="integrity.tone" :icon="integrity.icon" size="xs" :label="integrity.label" />
                    </template>
                    <span class="flex flex-col gap-2 text-2xs text-muted">
                        <span class="text-xs font-medium text-content">{{ t(`sandbox.sandboxAudit.integrityTitle`) }}</span>
                        <span v-if="verifyError !== undefined" :class="toneInk(`danger`)">{{ verifyError }}</span>
                        <span v-else-if="verdictText !== undefined" class="text-xs" :class="toneInk(verdictText.tone)">{{ verdictText.text }}</span>
                        <span>{{ t(`sandbox.sandboxAudit.integrityDescription`) }}</span>
                        <span>{{ t(`sandbox.sandboxAudit.reachNote`) }}</span>
                        <span v-if="verdict?.torn" class="text-subtle">{{ t(`sandbox.sandboxAudit.tornNote`) }}</span>
                        <span v-if="verdict?.prunedThrough !== undefined" class="text-subtle">
                            {{ t(`sandbox.sandboxAudit.prunedNote`, { date: formatDateTime(verdict.prunedThrough.at) }) }}
                        </span>
                        <span v-if="status?.oldestAt !== undefined" class="text-subtle">
                            {{ t(`sandbox.sandboxAudit.oldest`, { date: formatDateTime(status.oldestAt) }) }}
                        </span>
                    </span>
                </InfoHint>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `sm`, tone: `subtle` })"
                    :disabled="isChecking"
                    :aria-label="t(`sandbox.sandboxAudit.checkAgain`)"
                    v-tooltip.bottom="t(`sandbox.sandboxAudit.checkAgain`)"
                    @click="void recheck()"
                >
                    <Icon name="refresh" :spin="isChecking" class="text-2xs" />
                </button>
            </span>

            <RouterLink v-if="outsideCopy !== undefined" :to="retentionPage()" :class="ui.chip()" v-tooltip.bottom="outsideCopy.tip">
                <Icon name="external-link" class="text-xs" :class="toneInk(outsideCopy.tone)" />{{ outsideCopy.label }}
            </RouterLink>

            <span ref="downloadTrigger" class="inline-flex">
                <Button :label="t(`sandbox.sandboxAudit.downloadButton`)" size="small" tier="boring" :aria-expanded="downloadOpen" @click="downloadOpen = !downloadOpen">
                    <template #icon><Icon name="download" /></template>
                </Button>
            </span>
            <AnchoredOverlay v-model="downloadOpen" :anchor="downloadTrigger" side="bottom" cross="end">
                <div class="flex w-80 max-w-full flex-col gap-3 p-3">
                    <div class="flex flex-col gap-0.5">
                        <span class="text-xs font-medium text-content">{{ t(`sandbox.sandboxAudit.downloadTitle`) }}</span>
                        <span class="text-2xs text-muted">{{ t(`sandbox.sandboxAudit.downloadDescription`) }}</span>
                    </div>
                    <div class="flex flex-wrap gap-1.5">
                        <button
                            v-for="preset in PRESETS"
                            :key="preset.value"
                            type="button"
                            :class="ui.chip({ on: activePreset === preset.value })"
                            :aria-pressed="activePreset === preset.value"
                            @click="pickPreset(preset.value)"
                        >
                            {{ preset.label() }}
                        </button>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <label class="ui-field">
                            <span class="ui-field-label">{{ t(`sandbox.sandboxAudit.from`) }}</span>
                            <input v-model="exportFrom" type="date" :class="ui.input({ size: `sm` })" />
                        </label>
                        <label class="ui-field">
                            <span class="ui-field-label">{{ t(`sandbox.sandboxAudit.to`) }}</span>
                            <input v-model="exportTo" type="date" :class="ui.input({ size: `sm` })" />
                        </label>
                    </div>
                    <Notice v-if="exportNotice !== undefined" :of="exportNotice" />
                    <Button tier="accent" :label="t(`sandbox.sandboxAudit.downloadButton`)" size="small" class="self-end" :loading="exporting" @click="void runExport()">
                        <template #icon><Icon name="download" /></template>
                    </Button>
                </div>
            </AnchoredOverlay>
        </div>

        <!-- Said whole, not behind the tag: an altered record is the one state on this page nobody may miss. -->
        <Notice v-if="verdictText?.tone === `danger`" tone="danger">{{ verdictText.text }}</Notice>

        <div v-if="run !== undefined" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span class="flex min-w-0 max-w-full items-center gap-1.5">
                <Icon name="robot" class="shrink-0 text-muted" />
                <span class="min-w-0 truncate text-content" v-tooltip.top.overflow="runTitle">{{ runTitle }}</span>
            </span>
            <span class="shrink-0 text-2xs tabular-nums text-subtle">{{ formatTimestamp(run.from) }}</span>
            <button type="button" :class="ui.textButton({ size: `xs` })" @click="showAll">{{ t(`sandbox.sandboxAudit.showAll`) }}</button>
        </div>
        <FilterBar
            v-else
            v-model="actorQuery"
            :placeholder="t(`sandbox.sandboxAudit.filterPlaceholder`)"
            :busy="isLoading"
            clearable
        >
            <template #controls>
                <SegmentedControl v-model="actionFilter" size="xs" :options="actionFilters()" />
            </template>
        </FilterBar>

        <section :aria-label="t(`sandbox.sandboxAudit.records`)">
            <Notice v-if="listError !== undefined" tone="danger" :retry>{{ listError }}</Notice>
            <AuditRecordsOutline v-else-if="isLoading" />
            <div v-else-if="days.length === 0" :class="ui.emptyState(`flex flex-col items-center gap-2 py-10`)">
                <span>{{ run !== undefined || filtering ? t(`sandbox.sandboxAudit.nothingMatchesFilter`) : t(`sandbox.sandboxAudit.empty`) }}</span>
                <Button v-if="run === undefined && filtering" tier="boring" size="small" :label="t(`ui.action.clearFilter`)" @click="clearFilters" />
            </div>
            <!-- `overflow-clip`, not `hidden`: it rounds the rows' corners without becoming the scroller the day headings stick to. -->
            <div v-else class="overflow-clip rounded-xl bg-card shadow-sm">
                <div v-for="day in days" :key="day.label">
                    <div class="sticky top-0 z-1 border-b border-line-subtle bg-card px-4 py-2">
                        <SectionHeader :label="day.label" :heading="3" density="dense" />
                    </div>
                    <div class="flex flex-col divide-y divide-line-subtle/50">
                        <ListFill :pitch="36">
                            <DisclosureRow
                                v-for="entry in day.entries"
                                :key="entry.key"
                                density="compact"
                                body="rail"
                                :icon="actionIcon(entry.action)"
                                :tone="rowTone(entry)"
                                :open="opened === entry.key"
                                @update:open="(open: boolean) => (opened = open ? entry.key : undefined)"
                            >
                                <template #title>
                                    <!-- The target claims no width of its own (`w-0 grow`): it fills what the action and the facts leave and is cut
                                         first, so a long id never pushes who and when onto a second line. -->
                                    <span class="flex min-w-0 items-baseline gap-1.5 text-xs">
                                        <span class="min-w-0 font-medium text-content">{{ actionTitle(entry.action) }}</span>
                                        <span v-if="entry.target !== undefined" class="w-0 min-w-0 grow truncate font-normal text-muted" v-tooltip.top.overflow="entry.target">
                                            {{ entry.target }}
                                        </span>
                                    </span>
                                </template>
                                <template #meta>
                                    <StatusBadge v-if="outcomeBadge(entry) !== undefined" :variant="outcomeBadge(entry)!.variant" :label="outcomeBadge(entry)!.label" size="xs" />
                                    <span v-if="entry.records.length > 1" class="text-2xs tabular-nums text-subtle" v-tooltip.top="burstTip(entry)">
                                        ×{{ entry.records.length }}
                                    </span>
                                    <span class="max-w-48 truncate text-2xs text-muted" v-tooltip.top.overflow="actorShort(entryActor(entry).actor, titleOf)">
                                        {{ actorShort(entryActor(entry).actor, titleOf) }}<span v-if="entryActor(entry).others > 0" class="text-subtle"> +{{ entryActor(entry).others }}</span>
                                    </span>
                                    <span class="w-9 shrink-0 text-right text-2xs tabular-nums text-subtle" v-tooltip.top="formatTimestamp(entry.at)">
                                        {{ formatClock(entry.at) }}
                                    </span>
                                </template>
                                <!-- What the record says, then each record the row stands for: when, who, and its seal. -->
                                <template #below>
                                    <div class="flex flex-col gap-2 pb-1 text-2xs">
                                        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                                            <dt class="text-subtle">{{ t(`sandbox.sandboxAudit.action`) }}</dt>
                                            <dd class="font-mono text-content">{{ entry.action }}</dd>
                                            <template v-if="entry.target !== undefined">
                                                <dt class="text-subtle">{{ t(`sandbox.sandboxAudit.target`) }}</dt>
                                                <dd class="text-content [overflow-wrap:anywhere]">{{ entry.target }}</dd>
                                            </template>
                                            <template v-if="detailLines(entry).length > 0">
                                                <dt class="text-subtle">{{ t(`sandbox.sandboxAudit.details`) }}</dt>
                                                <dd class="font-mono text-content [overflow-wrap:anywhere]">
                                                    <div v-for="line in detailLines(entry)" :key="line">{{ line }}</div>
                                                </dd>
                                            </template>
                                        </dl>
                                        <ul class="flex flex-col gap-0.5 border-t border-line-subtle pt-2">
                                            <!-- 10rem before the seal goes under who it was, who had no room left at all beside it on a phone. -->
                                            <li v-for="record in entry.records" :key="record.id" class="flex min-w-0 flex-wrap items-center gap-x-3">
                                                <span class="shrink-0 tabular-nums text-subtle">{{ formatTimestamp(record.at) }}</span>
                                                <span class="truncate-hover min-w-[min(100%,10rem)] flex-1 text-content" v-tooltip.top.overflow="actorLine(record.actor, titleOf)">{{ actorLine(record.actor, titleOf) }}</span>
                                                <span class="flex shrink-0 items-center gap-1 font-mono text-subtle">
                                                    {{ t(`sandbox.sandboxAudit.hash`) }} {{ record.hash.slice(0, 8) }}…
                                                    <CopyButton :text="record.hash" />
                                                </span>
                                            </li>
                                        </ul>
                                        <RouterLink v-if="conversationOf(entry) !== undefined" :to="here(page.agent(conversationOf(entry)!))" :class="ui.textButton({ size: `xs` })" class="self-start">
                                            <Icon name="comments" class="shrink-0" /> {{ t(`sandbox.sandboxAudit.openConversation`) }}
                                        </RouterLink>
                                    </div>
                                </template>
                            </DisclosureRow>
                        </ListFill>
                    </div>
                </div>
                <div v-if="hasOlder" class="flex justify-center border-t border-line-subtle px-4 py-2">
                    <Button :label="t(`sandbox.sandboxAudit.showOlder`)" size="small" tier="quiet" :loading="loadingOlder" @click="void loadOlder()" />
                </div>
            </div>
            <p v-if="!hasOlder && status?.oldestAt !== undefined && days.length > 0" class="mt-2 px-1 text-2xs text-subtle">
                {{ t(`sandbox.sandboxAudit.oldest`, { date: formatDateTime(status.oldestAt) }) }}
            </p>
        </section>
    </div>
</template>
