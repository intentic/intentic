<script setup lang="ts">
import { allLoaded, dataOf } from "@intentic/extension-api";
import {
    type ActionItem,
    AddressField,
    Await,
    ConfirmDialog,
    CopyButton,
    formatBytes,
    Icon,
    type IconName,
    Notice,
    noticeOf,
    OverflowActions,
    Row,
    RowGroup,
    RowNote,
    Section,
    SkeletonRows,
    StatusBadge,
    timeAgo,
} from "@intentic/extension-ui";
import { computed, ref } from "vue";
import SharedExplainer from "./SharedExplainer.vue";
import { ACCESS_GLYPH, accessWords, badgeOf, expiryWords, KIND_GLYPH, noteOf, viewWords } from "./sharedLinkRows";
import { howOf, type SharedRow, sharedRows, updatable, urlOf } from "./sharedRows";
import { usePorts } from "./usePorts";
import { usePublic } from "./usePublic";
import { useShareLinks } from "./useShareLinks";
import { useShares } from "./useShares";
import { t } from "./i18n.js";

// The Shared tab (registered as the hub's `public` view, its address since before it held everything): EVERYTHING SHARED,
// ONE LIST (2026-12-19). What the editor's one Share dialog made, Live from this sandbox or as a Snapshot, and whatever
// sits in `public/` (an agent's site, a file put there by hand). Each row answers in the order a reader asks: what is it,
// how is it shared and to whom, is it working; then its link to copy, and Update, Change access and Stop sharing behind
// its menu. The address `public/` is served at closes the list, since it is what an agent building a site there needs.
// Read when the tab opens, on the outbox's file push and the ports push, never on a timer. Renders a BODY only; the hub
// owns the Page and header.

const links = useShareLinks();
const pages = useShares();
const outbox = usePublic();
const ports = usePorts();

// The list waits for what it is made of; the ports only add to it, so a scan that fails leaves the rest standing.
const loaded = computed(() => allLoaded([links.loaded.value, pages.loaded.value, outbox.loaded.value] as const));
const rows = computed(() =>
    sharedRows({
        links: dataOf(links.loaded.value),
        pages: dataOf(pages.loaded.value),
        outbox: dataOf(outbox.loaded.value),
        ports: dataOf(ports.loaded.value),
    }),
);

const HOW_GLYPH = { live: `server`, snapshot: `cloud` } as const satisfies Record<ReturnType<typeof howOf>, IconName>;

const glyphOf = (row: SharedRow): IconName => {
    switch (row.kind) {
        case `link`:
            return KIND_GLYPH[row.link.source.kind];
        case `page`:
            return KIND_GLYPH.conversation;
        case `outbox`:
            return row.entry.folder ? KIND_GLYPH.folder : KIND_GLYPH.file;
        default:
            return `play`;
    }
};

const titleOf = (row: SharedRow): string => {
    switch (row.kind) {
        case `link`:
            return row.link.title;
        case `page`:
            return row.page.title;
        case `outbox`:
            return row.entry.path;
        default:
            return row.port.title;
    }
};

// After the way it is shared: who can open it (a snapshot's access), and the one fact a reader checks next.
const detailOf = (row: SharedRow): readonly string[] => {
    switch (row.kind) {
        case `link`:
            return [accessWords(row.link), expiryWords(row.link), viewWords(row.link)];
        case `page`:
            return [
                t(
                    `shared.page`,
                    {
                        when: timeAgo(row.page.sharedAt, { days: true }),
                        count: row.page.messages,
                        detail: row.page.detail === `messages` ? t(`shared.messagesOnly`) : t(`shared.withAgentWork`),
                    },
                    row.page.messages,
                ),
            ];
        case `outbox`:
            return [
                row.entry.folder ? `public/${row.entry.path}/` : `public/${row.entry.path}`,
                row.entry.folder ? t(`shared.files`, { n: row.entry.files }, row.entry.files) : formatBytes(row.entry.bytes),
            ];
        default:
            return [t(`shared.port`, { port: row.port.port })];
    }
};

const badge = (row: SharedRow): { readonly variant: `info` | `neutral` | `warning` | `danger`; readonly label: string } | undefined => {
    if (row.kind === `link`) {
        return badgeOf(row.link);
    }
    if (row.kind === `outbox` && row.entry.blocked.length > 0) {
        return { variant: `danger`, label: t(`shared.blocked`) };
    }
    return undefined;
};

const busy = ref<string>();
const actionError = ref<string>();
const stopping = ref<SharedRow>();

const act = async (row: SharedRow, action: () => Promise<void>): Promise<void> => {
    actionError.value = undefined;
    busy.value = row.key;
    try {
        await action();
    } catch (caught) {
        actionError.value = caught instanceof Error ? caught.message : t(`common.actionFailed`);
    } finally {
        busy.value = undefined;
    }
};

const update = (row: SharedRow): Promise<void> =>
    act(row, async () => {
        if (row.kind === `link`) {
            await links.update.mutateAsync(row.link.id);
        } else if (row.kind === `page`) {
            await pages.update.mutateAsync(row.page.id);
        }
    });

const stop = async (): Promise<void> => {
    const row = stopping.value;
    stopping.value = undefined;
    if (row === undefined) {
        return;
    }
    await act(row, async () => {
        switch (row.kind) {
            case `link`:
                await links.remove.mutateAsync(row.link.id);
                return;
            case `page`:
                await pages.remove.mutateAsync(row.page.id);
                return;
            case `outbox`:
                await outbox.unpublish(row.entry.path);
                return;
            default:
                await ports.unforward(row.port.port);
        }
    });
};

const actionsOf = (row: SharedRow): ActionItem[] => [
    ...(updatable(row)
        ? [
              {
                  id: `update`,
                  label: row.kind === `link` && row.link.state === `failed` ? t(`sharedLinks.tryAgain`) : t(`sharedLinks.update`),
                  icon: `refresh`,
                  note: t(`sharedLinks.updateNote`),
                  disabled: busy.value !== undefined,
                  run: () => void update(row),
              } satisfies ActionItem,
          ]
        : []),
    ...(row.kind === `link`
        ? [
              {
                  id: `access`,
                  label: t(`sharedLinks.changeAccess`),
                  icon: ACCESS_GLYPH[row.link.access.kind],
                  disabled: busy.value !== undefined || row.link.state === `held`,
                  run: () => void act(row, () => links.changeAccess(row.link.id)),
              } satisfies ActionItem,
          ]
        : []),
    {
        id: `stop`,
        label: t(`sharedLinks.stopSharing`),
        icon: `trash`,
        danger: true,
        disabled: busy.value !== undefined,
        run: () => {
            stopping.value = row;
        },
    },
];

const stopWords = computed(() => {
    const row = stopping.value;
    if (row === undefined) {
        return ``;
    }
    return row.kind === `link` ? t(`sharedLinks.stopDescription`) : row.kind === `outbox` ? t(`shared.stopOutbox`) : t(`shared.stopLive`);
});
</script>

<template>
    <Await :of="loaded" imprint="preview.shared" :label="t(`shared.reading`)">
        <template #fallback>
            <!-- Under the section's own heading, as the links land: without it the rows dropped a line when they came. -->
            <Section :label="t(`shared.shared`)" :heading="3">
                <template #info><SharedExplainer /></template>
                <RowGroup role="status" aria-busy="true" :aria-label="t(`shared.reading`)">
                    <SkeletonRows :rows="3" description control />
                </RowGroup>
            </Section>
        </template>
        <template #default="{ data: [list], refreshError }">
            <Section :label="t(`shared.shared`)" :heading="3">
                <template #info><SharedExplainer /></template>
                <template v-if="list.usage" #actions>
                    <span class="text-2xs text-subtle tabular-nums">{{
                        t(`sharedLinks.usage`, { used: formatBytes(list.usage.usedBytes), max: formatBytes(list.usage.accountMaxBytes) })
                    }}</span>
                </template>

                <Notice v-if="actionError" :of="noticeOf(actionError)" class="mb-2" />
                <Notice v-else-if="refreshError" :of="noticeOf(refreshError)" class="mb-2" />

                <RowGroup>
                    <!-- Why no snapshot can be made now, where it matters: links exist, or the platform is only out of reach. -->
                    <RowNote v-if="noteOf(list)" :tone="noteOf(list)?.tone" icon="cloud">{{ noteOf(list)?.text }}</RowNote>
                    <RowNote v-if="rows.length === 0" variant="empty">{{ t(`shared.empty`) }}</RowNote>
                    <Row
                        v-for="row in rows"
                        :key="row.key"
                        :icon="glyphOf(row)"
                        :title="titleOf(row)"
                        :tone="row.kind === `link` && row.link.state === `failed` ? `danger` : undefined"
                        indent
                    >
                        <!-- One run of words that wraps where it fills, its glyphs inline: parts as boxes broke one to a line. -->
                        <template #description>
                            <span>
                                <Icon :name="HOW_GLYPH[howOf(row)]" class="text-2xs" />
                                {{ howOf(row) === `live` ? t(`shared.live`) : t(`shared.snapshot`) }}
                                <template v-for="(part, index) in detailOf(row)" :key="index">
                                    <span aria-hidden="true">&nbsp;· </span>
                                    <Icon v-if="index === 0 && row.kind === `link`" :name="ACCESS_GLYPH[row.link.access.kind]" class="text-2xs" />
                                    {{ part }}
                                </template>
                            </span>
                        </template>
                        <template v-if="badge(row)" #meta>
                            <StatusBadge :variant="badge(row)?.variant ?? `neutral`" :label="badge(row)?.label" size="xs" />
                        </template>
                        <template #control>
                            <CopyButton v-if="urlOf(row)" :text="urlOf(row) ?? ``" :label="t(`sharedLinks.copyLink`)" />
                            <OverflowActions :actions="actionsOf(row)" :header="titleOf(row)" />
                        </template>
                        <template v-if="row.kind === `link` && (row.link.state === `failed` || row.link.viewers.length > 0)" #below>
                            <p v-if="row.link.state === `failed`" class="text-2xs text-danger">{{ row.link.error ?? t(`sharedLinks.state.failed`) }}</p>
                            <!-- Who opened an invite link: the one fact a password or an open link cannot tell. -->
                            <ul v-else class="flex flex-col gap-0.5 text-2xs text-subtle">
                                <li v-for="viewer in row.link.viewers" :key="viewer.email" class="flex min-w-0 items-baseline gap-1.5">
                                    <Icon name="user" class="shrink-0" />
                                    <span class="truncate text-muted">{{ viewer.email }}</span>
                                    <span class="shrink-0">{{
                                        t(`sharedLinks.viewerViews`, { n: viewer.views, when: timeAgo(viewer.lastAt, { days: true }) }, viewer.views)
                                    }}</span>
                                </li>
                            </ul>
                        </template>
                        <!-- A file the outbox holds but refuses sits there looking shared; this is the only line that says otherwise. -->
                        <template v-else-if="row.kind === `outbox` && row.entry.blocked.length > 0" #below>
                            <ul class="flex flex-col gap-0.5 text-2xs text-danger">
                                <li v-for="file in row.entry.blocked" :key="file.path" class="break-words">
                                    {{ t(`shared.notServed`, { path: file.path, why: file.why }) }}
                                </li>
                            </ul>
                        </template>
                        <template v-else-if="row.kind === `page` && !row.page.url" #below>
                            <p class="text-2xs text-danger">{{ t(`shared.noAddress`) }}</p>
                        </template>
                    </Row>
                </RowGroup>

                <!-- Where `public/` is served: what an agent building a site there, or a reader putting a file in, needs. -->
                <div class="mt-3 flex flex-col gap-1.5">
                    <span class="text-xs text-muted">{{ t(`shared.outboxAt`) }}</span>
                    <AddressField v-if="outbox.url.value" :value="outbox.url.value" openable :copy-label="t(`shared.copyAddress`)" :open-label="t(`common.newTab`)" />
                    <span v-else class="text-xs text-subtle">{{ t(`shared.noAddress`) }}</span>
                </div>
            </Section>

            <ConfirmDialog
                :open="stopping !== undefined"
                :header="t(`sharedLinks.stopHeader`, { title: stopping === undefined ? `` : titleOf(stopping) })"
                :description="stopWords"
                :confirm-label="t(`sharedLinks.stopSharing`)"
                confirm-icon="trash"
                @cancel="stopping = undefined"
                @confirm="stop"
            />
        </template>
    </Await>
</template>
