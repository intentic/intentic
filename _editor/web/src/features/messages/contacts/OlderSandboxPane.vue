<script setup lang="ts">
import type { S2sGrantKind, S2sGrantsUpdate } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Button, ConfirmDialog, Notice, Row, RowGroup, StatusBadge, ui } from "@intentic/ui";
import { timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { grantsOfTerms, type OlderSandbox, termsUpdateOf } from "../../../models/messages/olderSandboxes";
import { useOlderWrite } from "../../../models/messages/useOlderSandboxes";
import GrantsEditor from "./GrantsEditor.vue";

// compat(daemon<1.437.0): the whole component; every sandbox is a contact then.
// AN OLDER SANDBOX, opened from the contact list's Older sandboxes (docs/architecture/links.md): one on a build from before
// contacts, reached by a link, so there is no conversation to show. A link minted here lets it hand this sandbox tasks: its
// waiting tasks answered first, then what it may do here, drawn as a contact's grants are (the three a link carries), and
// its revoke. A link card here hands it tasks: whether it answers, and its removal. Either retires by itself once both
// sandboxes take contacts, when the other one is a contact like any other.

const props = defineProps<{
    older: OlderSandbox;
    compact?: boolean;
}>();
const emit = defineEmits<{ closed: [] }>();

const t = useT();
const LINK_GRANTS: readonly S2sGrantKind[] = [`task`, `records`, `operate`];

const link = computed(() => (props.older.kind === `link` ? props.older.link : undefined));
const card = computed(() => (props.older.kind === `card` ? props.older : undefined));
const line = computed(() => (props.older.kind === `card` ? t(`sandbox.messages.older.takes`) : t(`sandbox.messages.older.hands`)));

const STATE = {
    online: { variant: `success`, label: () => t(`sandbox.linkedSandboxRows.online`) },
    revoked: { variant: `danger`, label: () => t(`sandbox.linkedSandboxRows.revoked`) },
    quiet: { variant: `neutral`, label: () => t(`sandbox.linkedSandboxRows.notAnswering`) },
} as const;
const state = computed(() => (card.value === undefined ? undefined : STATE[card.value.state]));

const write = useOlderWrite(() => props.older);
const busy = write.busy;
const notice = write.notice;
const grants = computed(() => (link.value === undefined ? undefined : grantsOfTerms(link.value.terms)));
const change = (grant: S2sGrantsUpdate): void => {
    if (link.value !== undefined) {
        void write.terms(link.value.id, termsUpdateOf(grant));
    }
};
const decide = (request: string, approve: boolean): void => {
    if (link.value !== undefined) {
        void write.decide(link.value.id, request, approve);
    }
};
const used = computed(() => {
    const held = link.value;
    if (held === undefined) {
        return ``;
    }
    return [
        t(`sandbox.linkedSandboxes.conversations`, { count: held.conversations }, held.conversations),
        held.lastUsedAt === undefined ? t(`sandbox.linkedSandboxes.neverUsed`) : t(`sandbox.linkedSandboxes.usedAgo`, { ago: timeAgo(held.lastUsedAt, { days: true }) }),
    ].join(` · `);
});
const askedLine = (task: string, askedAt: number): string =>
    `${task.replace(/\s+/g, ` `).slice(0, 160)} · ${t(`sandbox.linkedSandboxes.askedAgo`, { ago: timeAgo(askedAt, { days: true }) })}`;

// Ending it: a link minted here is revoked (its token stops working there at once), a card here is removed. The run is the
// ledger's; the Messages page leaves this pane once it is done (MessagesView.vue), and a refusal is this pane's notice.
const ending = ref(false);
const end = (): void => {
    ending.value = false;
    void write.end();
};
</script>

<template>
    <section class="flex flex-col gap-5 overflow-y-auto" :data-older="older.key">
        <header class="flex min-h-9 shrink-0 items-center gap-3 border-b border-line-subtle pb-3">
            <button v-if="compact" type="button" :class="ui.iconButton({ size: `md` }, `-ml-1 shrink-0`)" :aria-label="t(`sandbox.messages.chat.back`)" @click="emit(`closed`)">
                <Icon name="arrow-left" />
            </button>
            <Avatar :size="36" :name="older.name" />
            <div class="min-w-0 flex-1">
                <h2 class="truncate text-sm font-semibold text-content">{{ older.name }}</h2>
                <p class="truncate text-xs text-muted">{{ line }}</p>
            </div>
            <StatusBadge v-if="state" size="xs" :variant="state.variant" :label="state.label()" class="shrink-0" />
            <button
                v-if="!compact"
                type="button"
                :class="ui.iconButton({ size: `md` }, `shrink-0`)"
                :aria-label="t(`ui.action.close`)"
                v-tooltip.bottom="t(`ui.action.close`)"
                @click="emit(`closed`)"
            >
                <Icon name="times" />
            </button>
        </header>

        <div class="flex w-full max-w-xl flex-col gap-5">
            <template v-if="link && grants">
                <!-- A task that waits for a person here, answered where it waits: nothing of it has run yet. -->
                <RowGroup v-if="link.requests.length > 0" :label="t(`sandbox.messages.older.asks`)" data-older-waiting>
                    <Row v-for="request in link.requests" :key="request.id" icon="clock" :title="request.title ?? t(`sandbox.linkedSandboxes.aTask`)" :description="askedLine(request.task, request.askedAt)">
                        <template #control>
                            <Button tier="accent" :label="t(`sandbox.linkedSandboxes.allow`)" size="small" :disabled="busy" @click="decide(request.id, true)" />
                            <Button :label="t(`sandbox.linkedSandboxes.decline`)" size="small" tier="quiet" tone="danger" :disabled="busy" @click="decide(request.id, false)" />
                        </template>
                    </Row>
                </RowGroup>
                <div class="flex flex-col gap-1.5">
                    <span class="text-2xs text-subtle">{{ t(`sandbox.messages.contacts.mayHere`) }}</span>
                    <GrantsEditor :grants="grants" :kinds="LINK_GRANTS" :disabled="busy" @change="change" />
                </div>
                <p class="text-xs text-muted">{{ used }}</p>
            </template>
            <p v-else-if="card?.detail" class="text-xs text-muted">{{ card.detail }}</p>

            <Notice v-if="notice" :of="notice" />
            <div class="flex flex-col items-start border-t border-line-subtle pt-3">
                <Button
                    :label="link ? t(`ui.action.revoke`) : t(`ui.action.remove`)"
                    size="small"
                    tier="quiet"
                    tone="danger"
                    :disabled="busy"
                    data-older-end
                    @click="ending = true"
                >
                    <template #icon><Icon :name="link ? `ban` : `trash`" /></template>
                </Button>
            </div>
        </div>

        <ConfirmDialog
            :open="ending"
            :header="link ? t(`sandbox.messages.older.revokeAsk`, { name: older.name }) : t(`sandbox.messages.older.removeAsk`, { name: older.name })"
            :description="link ? t(`sandbox.messages.older.revokeWhat`) : t(`sandbox.messages.older.removeWhat`)"
            :confirm-label="link ? t(`ui.action.revoke`) : t(`ui.action.remove`)"
            :confirm-icon="link ? `ban` : `trash`"
            destructive
            :loading="busy"
            @confirm="end"
            @cancel="ending = false"
        />
    </section>
</template>
