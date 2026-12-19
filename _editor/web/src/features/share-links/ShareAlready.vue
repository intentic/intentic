<!-- What the thing being shared is shared as already, at the head of the Share dialog: each Snapshot or Live share with its
     address to copy again, Update where there is something to take again, and Stop sharing, which asks once in place
     before it takes the share down. Stopping a share was only on Sandbox ▸ Public, which nobody went looking for from Share
     (2026-12-15, the owner: "how can a user stop sharing what he shared?"); the Shared tab keeps the whole list. Nothing
     shared yet draws nothing. -->
<script setup lang="ts">
import type { PortsList } from "@intentic/sandbox-contract/schemas/ports";
import type { PublicList } from "@intentic/sandbox-contract/schemas/public";
import type { ShareList } from "@intentic/sandbox-contract/schemas/share";
import { errorMessage } from "@intentic/base/errors";
import { AddressField, Button, Icon, Notice } from "@intentic/ui";
import { formatDayMonthTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { useSandboxScope } from "../../client/sandbox/scope/useSandboxScope";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import type { ShareSource } from "../../models/share-links/shareHow";
import { howOf, type SharedAlready, sharedAlready } from "../../models/share-links/sharedAlready";
import { useShareLinks } from "../../models/share-links/useShareLinks";
import { accessWord, HOW_GLYPH, howWord } from "../../models/share-links/shareLinkWords";

const t = useT();
const scope = useSandboxScope();
const queryClient = useQueryClient();

const { source } = defineProps<{ source: ShareSource | undefined }>();

const { list, invalidate } = useShareLinks();
// Each Live read only where it can hold this source, keyed as the Shared tab's lists are, so a share stopped here leaves
// them too: a conversation's pages, a file's or folder's copy in `public/`, an app's forwarded port.
const keys = { pages: scope.key(`share.list`), outbox: scope.key(`public.list`), ports: scope.key(`ports.list`) };
const { query: pages } = useSandboxQuery<ShareList>({
    queryKey: keys.pages,
    queryFn: () => scope.rpc.share.list(),
    staleTime: 0,
    retry: false,
    enabled: computed(() => source?.kind === `conversation`),
});
const { query: outbox } = useSandboxQuery<PublicList>({
    queryKey: keys.outbox,
    queryFn: () => scope.rpc.public.list(),
    retry: false,
    enabled: computed(() => source?.kind === `file` || source?.kind === `folder`),
});
const { query: ports } = useSandboxQuery<PortsList>({
    queryKey: keys.ports,
    queryFn: () => scope.rpc.ports.list(),
    retry: false,
    enabled: computed(() => source?.kind === `app` && source.port !== undefined),
});

const rows = computed(() =>
    sharedAlready(source, list.value?.links, { pages: pages.data.value?.shares, outbox: outbox.data.value, ports: ports.data.value?.ports }),
);

const detailOf = (row: SharedAlready): string => {
    switch (row.kind) {
        case `link`:
            return `${row.access === undefined ? `` : `${accessWord(row.access.kind)} · `}${formatDayMonthTime(row.at)}`;
        case `page`:
            return formatDayMonthTime(row.at);
        case `outbox`:
            return `public/${row.id}`;
        default:
            return t(`shareLinks.shareAlready.port`, { port: row.id });
    }
};

// The row asking "stop sharing?", the one being acted on, and what failed.
const asking = ref<string>();
const acting = ref<string>();
const failed = ref<{ readonly title: string; readonly why: string }>();
const keyOf = (row: SharedAlready): string => `${row.kind}:${row.id}`;

const act = async (row: SharedAlready, title: string, work: () => Promise<void>): Promise<void> => {
    acting.value = keyOf(row);
    failed.value = undefined;
    try {
        await work();
        asking.value = undefined;
    } catch (cause) {
        failed.value = { title, why: errorMessage(cause) };
    } finally {
        acting.value = undefined;
    }
};

const refresh = async (key: unknown[]): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: key });
};

const stop = (row: SharedAlready): Promise<void> =>
    act(row, t(`shareLinks.shareAlready.couldNotStop`), async () => {
        switch (row.kind) {
            case `link`:
                await scope.rpc.shareLinks.remove({ id: row.id });
                return invalidate();
            case `page`:
                await scope.rpc.share.remove({ id: row.id });
                return refresh(keys.pages);
            case `outbox`:
                await scope.rpc.public.unpublish({ path: row.id });
                return refresh(keys.outbox);
            default:
                await scope.rpc.ports.unforward({ port: Number(row.id) });
                return refresh(keys.ports);
        }
    });

// Takes it again from where it came from, behind the same address: a snapshot's copy, a page's turns, a file's copy in
// `public/`.
const update = (row: SharedAlready): Promise<void> =>
    act(row, t(`shareLinks.shareAlready.couldNotUpdate`), async () => {
        if (row.kind === `link`) {
            await scope.rpc.shareLinks.update({ id: row.id });
            return invalidate();
        }
        if (row.kind === `page`) {
            await scope.rpc.share.update({ id: row.id });
            return refresh(keys.pages);
        }
        if (source !== undefined && `path` in source) {
            await scope.rpc.public.publish({ path: source.path });
            await refresh(keys.outbox);
        }
    });
</script>

<template>
    <section v-if="rows.length > 0" class="flex flex-col gap-2 border-b border-line pb-3">
        <h3 class="text-xs font-medium text-muted">{{ t(`shareLinks.shareAlready.heading`, { count: rows.length }, rows.length) }}</h3>
        <Notice v-if="failed" tone="danger" size="sm">
            <span class="block font-medium">{{ failed.title }}</span>
            {{ failed.why }}
        </Notice>
        <ul class="flex max-h-60 flex-col gap-3 overflow-auto">
            <li v-for="row in rows" :key="keyOf(row)" class="flex flex-col gap-1.5">
                <AddressField
                    v-if="row.url"
                    :value="row.url"
                    openable
                    :copy-label="t(`shareLinks.shareLinkDialog.copyLink`)"
                    :open-label="t(`shareLinks.shareLinkDialog.openLink`)"
                />
                <p v-else-if="row.blocked" class="text-xs text-danger">{{ t(`shareLinks.shareAlready.notServed`, { why: row.blocked }) }}</p>
                <div class="flex min-h-7 items-center gap-2 text-2xs text-subtle">
                    <span v-if="asking === keyOf(row)" class="min-w-0 flex-1 text-content">{{ t(`shareLinks.shareAlready.confirm`) }}</span>
                    <span v-else class="flex min-w-0 flex-1 items-baseline gap-1.5" :title="row.title">
                        <Icon :name="HOW_GLYPH[howOf(row)]" class="shrink-0" />
                        <span class="min-w-0 truncate">{{ howWord(howOf(row)) }} · {{ detailOf(row) }}</span>
                    </span>
                    <Button v-if="asking === keyOf(row)" tier="quiet" size="small" :label="t(`shareLinks.shareAlready.keep`)" @click="asking = undefined" />
                    <Button
                        v-else-if="row.updatable"
                        tier="quiet"
                        size="small"
                        :label="t(`shareLinks.shareAlready.update`)"
                        :loading="acting === keyOf(row)"
                        :disabled="acting !== undefined"
                        @click="update(row)"
                    />
                    <!-- One button that turns into its own confirm, so the focus stays on it for a keyboard press. -->
                    <Button
                        :tier="asking === keyOf(row) ? `accent` : `quiet`"
                        tone="danger"
                        size="small"
                        :label="t(`shareLinks.shareAlready.stop`)"
                        :loading="acting === keyOf(row) && asking === keyOf(row)"
                        :disabled="acting !== undefined && acting !== keyOf(row)"
                        @click="asking === keyOf(row) ? stop(row) : (asking = keyOf(row))"
                    />
                </div>
            </li>
        </ul>
    </section>
</template>
