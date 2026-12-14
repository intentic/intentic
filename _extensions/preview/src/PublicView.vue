<script setup lang="ts">
import { AddressField, Await, Button, Icon, Notice, noticeOf, Section, StatusBadge } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import SharedConversations from "./SharedConversations.vue";
import SharedLinks from "./SharedLinks.vue";
import SharePreview from "./SharePreview.vue";
import { usePublic } from "./usePublic";
import { t } from "./i18n.js";

// Public view: the workspace's outbox, with no auth in front, so nothing exposed can be a surprise. Refused files are
// listed as loudly as served ones (with why); the empty state explains the publishing convention itself; a shareable
// link is always labeled public. Renders a BODY only; the hub owns the Page and header.

const { loaded, url, unpublish } = usePublic();

const busy = ref<string>();
const actionError = ref<string>();
// A listing that never answered says so in its own place; up here, only one whose last answer still stands.
const notice = computed(() => actionError.value ?? (loaded.value.state === `ready` ? loaded.value.refreshError : undefined));

const withdraw = async (path: string): Promise<void> => {
    actionError.value = undefined;
    busy.value = path;
    try {
        await unpublish(path);
    } catch (err) {
        actionError.value = err instanceof Error ? err.message : t(`common.actionFailed`);
    } finally {
        busy.value = undefined;
    }
};

const KB = 1024;
const size = (bytes: number): string => {
    if (bytes < KB) {
        return `${bytes} B`;
    }
    const units = [`KB`, `MB`, `GB`];
    let value = bytes / KB;
    let unit = 0;
    while (value >= KB && unit < units.length - 1) {
        value /= KB;
        unit += 1;
    }
    return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
};
</script>

<template>
    <div class="flex flex-col gap-4">
        <Notice v-if="notice" :of="noticeOf(notice)" />

        <!-- What opens with the sandbox off leads; then the pages and files served only while it is on. -->
        <SharedLinks />

        <!-- Renders nothing when empty. -->
        <SharedConversations />

        <Section :label="t(`publicView.published`)" :heading="3">

            <!-- Shown even with nothing published: makes the empty state actionable and gives something to copy. -->
            <AddressField
                v-if="url"
                :value="url"
                openable
                class="mb-3"
                :copy-label="t(`publicView.copyAddress`)"
                :open-label="t(`common.newTab`)"
            />
            <div v-else class="mb-3 rounded-lg bg-card shadow-sm px-4 py-3 text-xs text-muted">
                {{ t(`publicView.sandboxNoPublicAddress`) }}
            </div>

            <!-- Empty list reads as 'nothing published' too quietly; skeleton rows (icon, path, size) stand in while loading,
                 until the list or its empty card has been seen once and can be drawn as it was. -->
            <Await :of="loaded" imprint="preview.public-files" :label="t(`publicView.readingPublishedFiles`)">
                <template #fallback>
                    <!-- The status is the card itself; the spoken line is out of flow, so the dividers still fall between the rows. -->
                    <div class="flex flex-col divide-y divide-line-subtle rounded-lg bg-card shadow-sm" role="status" aria-busy="true">
                        <span class="sr-only">{{ t(`publicView.readingPublishedFiles`) }}</span>
                        <div v-for="row in 3" :key="row" class="flex flex-wrap items-center gap-3 px-4 py-2" aria-hidden="true">
                            <span class="skeleton block h-3.5 w-3.5 shrink-0" />
                            <div class="flex w-24 min-w-0 grow flex-col gap-1">
                                <span class="skeleton block h-2.5" :class="[`w-48`, `w-64`, `w-40`][row % 3]" />
                                <span class="skeleton block h-2 w-12" />
                            </div>
                            <!-- Open, Share, Unpublish: what every served file's row ends with. -->
                            <div class="ml-auto flex max-w-full flex-wrap items-center gap-3">
                                <span class="skeleton mx-1.5 block h-5 w-5 shrink-0" />
                                <span class="skeleton block h-7 w-16 shrink-0 rounded-md" />
                                <span class="skeleton mx-2 block h-3.5 w-16 shrink-0" />
                            </div>
                        </div>
                    </div>
                </template>
                <template #default="{ data: { files } }">
                    <div v-if="files.length === 0" class="flex flex-col items-center gap-2 rounded-lg bg-card shadow-sm py-10 text-center">
                        <Icon name="globe" class="text-2xl text-subtle" />
                        <p class="text-sm text-muted">{{ t(`publicView.nothingPublished`) }}</p>
                        <p class="text-2xs text-subtle">
                            {{ t(`publicView.create`) }} <span class="font-mono">public/</span>
                            {{ t(`publicView.folderInWorkspacePut`) }}
                        </p>
                    </div>

                    <div v-else class="flex flex-col divide-y divide-line-subtle rounded-lg bg-card shadow-sm">
                        <div v-for="file in files" :key="file.path" class="flex items-center gap-3 px-4 py-2">
                            <Icon :name="file.blocked ? `times` : `file`" :class="file.blocked ? `shrink-0 text-danger` : `shrink-0 text-subtle`" />
                            <div class="min-w-0 flex-1">
                                <p class="truncate font-mono text-xs text-content" v-tooltip.top.overflow="file.path">{{ file.path }}</p>
                                <!-- A blocked file sits in the folder looking published; this line is the only thing that says otherwise. -->
                                <p v-if="file.blocked" class="truncate text-2xs text-danger">
                                    {{ t(`publicView.notServed`, { blocked: file.blocked }) }}
                                </p>
                                <p v-else class="text-2xs text-subtle">{{ size(file.size) }}</p>
                            </div>
                            <StatusBadge v-if="file.blocked" variant="danger" :label="t(`publicView.blocked`)" size="xs" />
                            <a
                                v-if="file.url"
                                :href="file.url"
                                target="_blank"
                                rel="noopener"
                                class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-overlay hover:text-content"
                                :aria-label="t(`publicView.openInNewTab`, { path: file.path })"
                                v-tooltip.bottom="t(`common.newTab`)"
                            >
                                <Icon name="external-link" />
                            </a>
                            <SharePreview v-if="file.url" :url="file.url" :label="t(`publicView.share`)" />
                            <Button
                                :label="t(`publicView.unpublish`)"
                                size="small"
                                tier="quiet" tone="danger"
                                :disabled="busy !== undefined"
                                @click="withdraw(file.path)"
                            >
                                <template #icon><Icon name="trash" /></template>
                            </Button>
                        </div>
                    </div>
                </template>
            </Await>
        </Section>
    </div>
</template>
