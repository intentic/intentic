<!-- What the thing being shared is shared as already, at the head of the Share dialog: each link or page with its address
     to copy again, and Stop sharing, which asks once in place before it takes the link down. Stopping a share was only on
     Sandbox ▸ Public, which nobody went looking for from Share (2026-12-15, the owner: "how can a user stop sharing what
     he shared?"); the Public tab keeps the whole list. Nothing shared yet draws nothing. -->
<script setup lang="ts">
import type { ShareList } from "@intentic/sandbox-contract/schemas/share";
import type { ShareLinkSource } from "@intentic/sandbox-contract/schemas/share-link";
import { errorMessage } from "@intentic/base/errors";
import { AddressField, Button, Icon, Notice } from "@intentic/ui";
import { formatDayMonthTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { useSandboxScope } from "../../client/sandbox/scope/useSandboxScope";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { type SharedAlready, sharedAlready } from "../../models/share-links/sharedAlready";
import { useShareLinks } from "../../models/share-links/useShareLinks";

const t = useT();
const scope = useSandboxScope();
const queryClient = useQueryClient();

const { source } = defineProps<{ source: ShareLinkSource | undefined }>();

const { list, invalidate } = useShareLinks();
// Pages in `public/` are a conversation's only; keyed as the Public tab's list is, so a page stopped here leaves it too.
const pagesKey = scope.key(`share.list`);
const { query: pages } = useSandboxQuery<ShareList>({
    queryKey: pagesKey,
    queryFn: () => scope.rpc.share.list(),
    staleTime: 0,
    retry: false,
});

const rows = computed(() => sharedAlready(source, list.value?.links, source?.kind === `conversation` ? pages.data.value?.shares : undefined));

// The row asking "stop sharing?", and the one being taken down.
const asking = ref<string>();
const stopping = ref<string>();
const failed = ref<string>();
const stop = async (row: SharedAlready): Promise<void> => {
    stopping.value = row.id;
    failed.value = undefined;
    try {
        if (row.kind === `link`) {
            await scope.rpc.shareLinks.remove({ id: row.id });
            await invalidate();
        } else {
            await scope.rpc.share.remove({ id: row.id });
            await queryClient.invalidateQueries({ queryKey: pagesKey });
        }
        asking.value = undefined;
    } catch (cause) {
        failed.value = errorMessage(cause);
    } finally {
        stopping.value = undefined;
    }
};
</script>

<template>
    <section v-if="rows.length > 0" class="flex flex-col gap-2 border-b border-line pb-3">
        <h3 class="text-xs font-medium text-muted">{{ t(`shareLinks.shareAlready.heading`, { count: rows.length }, rows.length) }}</h3>
        <Notice v-if="failed" tone="danger" size="sm">
            <span class="block font-medium">{{ t(`shareLinks.shareAlready.couldNotStop`) }}</span>
            {{ failed }}
        </Notice>
        <ul class="flex max-h-60 flex-col gap-3 overflow-auto">
            <li v-for="row in rows" :key="`${row.kind}:${row.id}`" class="flex flex-col gap-1.5">
                <AddressField
                    v-if="row.url"
                    :value="row.url"
                    openable
                    :copy-label="t(`shareLinks.shareLinkDialog.copyLink`)"
                    :open-label="t(`shareLinks.shareLinkDialog.openLink`)"
                />
                <div class="flex min-h-7 items-center gap-2 text-2xs text-subtle">
                    <Icon :name="row.kind === `link` ? `cloud` : `globe`" class="shrink-0" />
                    <span v-if="asking === row.id" class="min-w-0 flex-1 text-content">{{ t(`shareLinks.shareAlready.confirm`) }}</span>
                    <span v-else class="min-w-0 flex-1 truncate" :title="row.title">
                        {{ row.kind === `link` ? t(`shareLinks.shareAlready.link`) : t(`shareLinks.shareAlready.page`) }} ·
                        {{ formatDayMonthTime(row.at) }}
                    </span>
                    <Button v-if="asking === row.id" tier="quiet" size="small" :label="t(`shareLinks.shareAlready.keep`)" @click="asking = undefined" />
                    <!-- One button that turns into its own confirm, so the focus stays on it for a keyboard press. -->
                    <Button
                        :tier="asking === row.id ? `accent` : `quiet`"
                        tone="danger"
                        size="small"
                        :label="t(`shareLinks.shareAlready.stop`)"
                        :loading="stopping === row.id"
                        @click="asking === row.id ? stop(row) : (asking = row.id)"
                    />
                </div>
            </li>
        </ul>
    </section>
</template>
