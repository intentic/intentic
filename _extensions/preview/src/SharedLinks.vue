<script setup lang="ts">
import {
    type ActionItem,
    Await,
    ConfirmDialog,
    CopyButton,
    formatBytes,
    Icon,
    Notice,
    noticeOf,
    OverflowActions,
    Row,
    RowGroup,
    RowNote,
    Section,
    StatusBadge,
    timeAgo,
} from "@intentic/extension-ui";
import { ref } from "vue";
import SharedLinksExplainer from "./SharedLinksExplainer.vue";
import {
    ACCESS_GLYPH,
    accessWords,
    badgeOf,
    changeable,
    copyable,
    expiryWords,
    KIND_GLYPH,
    listShown,
    noteOf,
    viewWords,
} from "./sharedLinkRows";
import { type ShareLink, useShareLinks } from "./useShareLinks";
import { t } from "./i18n.js";

// Every link this sandbox shared that still exists: what it is, who can open it, until when, and how often it was
// opened (and by whom, for an invite). Leads the Public tab, since each one opens with the sandbox off, where the outbox
// below opens only while it is on. A row answers in the order a reader asks: is it working, who can get in, for how
// long, has anyone looked.

const { loaded, update, remove, changeAccess } = useShareLinks();

const busy = ref<string>();
const actionError = ref<string>();
const stopping = ref<ShareLink>();

const act = async <T,>(id: string, action: (id: string) => Promise<T>): Promise<void> => {
    actionError.value = undefined;
    busy.value = id;
    try {
        await action(id);
    } catch (caught) {
        actionError.value = caught instanceof Error ? caught.message : t(`common.actionFailed`);
    } finally {
        busy.value = undefined;
    }
};

const stop = async (): Promise<void> => {
    const link = stopping.value;
    stopping.value = undefined;
    if (link !== undefined) {
        await act(link.id, remove.mutateAsync);
    }
};

const actionsOf = (link: ShareLink): ActionItem[] => [
    {
        id: `update`,
        label: link.state === `failed` ? t(`sharedLinks.tryAgain`) : t(`sharedLinks.update`),
        icon: `refresh`,
        hint: { title: t(`sharedLinks.update`), note: t(`sharedLinks.updateNote`) },
        note: t(`sharedLinks.updateNote`),
        disabled: busy.value !== undefined || !changeable(link),
        run: () => void act(link.id, update.mutateAsync),
    },
    {
        id: `access`,
        label: t(`sharedLinks.changeAccess`),
        icon: ACCESS_GLYPH[link.access.kind],
        disabled: busy.value !== undefined || !changeable(link),
        run: () => void act(link.id, changeAccess),
    },
    {
        id: `stop`,
        label: t(`sharedLinks.stopSharing`),
        icon: `trash`,
        danger: true,
        disabled: busy.value !== undefined,
        run: () => {
            stopping.value = link;
        },
    },
];
</script>

<template>
    <Await :of="loaded" imprint="preview.shared-links">
        <template #fallback>
            <span role="status" aria-busy="true" :aria-label="t(`sharedLinks.sharedLinks`)" class="sr-only"></span>
        </template>
        <template #default="{ data: list, refreshError }">
            <Section v-if="listShown(list)" :label="t(`sharedLinks.sharedLinks`)" :heading="3">
                <template #info><SharedLinksExplainer /></template>
                <template v-if="list.usage" #actions>
                    <span class="text-2xs text-subtle tabular-nums">{{
                        t(`sharedLinks.usage`, { used: formatBytes(list.usage.usedBytes), max: formatBytes(list.usage.accountMaxBytes) })
                    }}</span>
                </template>

                <Notice v-if="actionError" :of="noticeOf(actionError)" class="mb-2" />
                <Notice v-else-if="refreshError" :of="noticeOf(refreshError)" class="mb-2" />

                <RowGroup>
                    <RowNote v-if="noteOf(list)" :tone="noteOf(list)?.tone" icon="cloud">{{ noteOf(list)?.text }}</RowNote>
                    <RowNote v-else-if="list.links.length === 0" variant="empty">{{ t(`sharedLinks.empty`) }}</RowNote>
                    <Row
                        v-for="link in list.links"
                        :key="link.id"
                        :icon="KIND_GLYPH[link.source.kind]"
                        :title="link.title"
                        :tone="link.state === `failed` ? `danger` : undefined"
                        indent
                    >
                        <template #description>
                            <span class="inline-flex min-w-0 flex-wrap items-center gap-x-1.5">
                                <span class="inline-flex min-w-0 items-center gap-1">
                                    <Icon :name="ACCESS_GLYPH[link.access.kind]" class="shrink-0 text-2xs" />
                                    <span class="truncate">{{ accessWords(link) }}</span>
                                </span>
                                <span aria-hidden="true">·</span>
                                <span>{{ expiryWords(link) }}</span>
                                <span aria-hidden="true">·</span>
                                <span>{{ viewWords(link) }}</span>
                            </span>
                        </template>
                        <template v-if="badgeOf(link)" #meta>
                            <StatusBadge :variant="badgeOf(link)?.variant ?? `neutral`" :label="badgeOf(link)?.label" size="xs" />
                        </template>
                        <template #control>
                            <CopyButton v-if="copyable(link)" :text="link.url" :label="t(`sharedLinks.copyLink`)" />
                            <OverflowActions :actions="actionsOf(link)" :header="link.title" />
                        </template>
                        <template v-if="link.state === `failed` || link.viewers.length > 0" #below>
                            <p v-if="link.state === `failed`" class="text-2xs text-danger">{{ link.error ?? t(`sharedLinks.state.failed`) }}</p>
                            <!-- Who opened an invite link: the one fact a password or an open link cannot tell. -->
                            <ul v-else class="flex flex-col gap-0.5 text-2xs text-subtle">
                                <li v-for="viewer in link.viewers" :key="viewer.email" class="flex min-w-0 items-center gap-1.5">
                                    <Icon name="user" class="shrink-0" />
                                    <span class="truncate text-muted">{{ viewer.email }}</span>
                                    <span class="shrink-0">{{
                                        t(`sharedLinks.viewerViews`, { n: viewer.views, when: timeAgo(viewer.lastAt, { days: true }) }, viewer.views)
                                    }}</span>
                                </li>
                            </ul>
                        </template>
                    </Row>
                </RowGroup>
            </Section>

            <ConfirmDialog
                :open="stopping !== undefined"
                :header="t(`sharedLinks.stopHeader`, { title: stopping?.title ?? `` })"
                :description="t(`sharedLinks.stopDescription`)"
                :confirm-label="t(`sharedLinks.stopSharing`)"
                confirm-icon="trash"
                @cancel="stopping = undefined"
                @confirm="stop"
            />
        </template>
    </Await>
</template>
