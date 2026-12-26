<script setup lang="ts">
import { ConfirmDialog, LeaveAsk, ProseField } from "@intentic/extension-ui";
import { computed, ref, watch } from "vue";
import { t } from "./i18n.js";
import { type Item, type ItemAction, refOf } from "./wire";

// The confirmation every write on the forge passes through: it lands under the connected account, where everyone who
// reads the project sees it, so it is asked once, with its words where it carries any. A comment's words, and the
// one a close posts first (prefilled with the commit when a pushed fix names the issue), are written here.

export interface PendingWrite {
    readonly item: Item;
    readonly verb: Exclude<ItemAction, `fix`>;
    // The words a close or a comment opens with.
    readonly prefill?: string;
}

// Confirming hands the write to the window (presses.ts) and the dialog goes: there is nothing in flight here to wait on.
const { pending } = defineProps<{ pending: PendingWrite | undefined }>();
const emit = defineEmits<{ confirm: [body: string]; cancel: [] }>();

const body = ref(``);
watch(
    () => pending,
    (next) => {
        if (next !== undefined) {
            body.value = next.prefill ?? ``;
        }
    },
);

const forge = computed(() => (pending?.item.host === `gitlab` ? `GitLab` : `GitHub`));
const itemRef = computed(() => (pending === undefined ? `` : refOf(pending.item)));
const verb = computed(() => pending?.verb ?? `comment`);
const words = computed(() => verb.value === `comment` || verb.value === `close`);

const header = computed(() => t(`press.${verb.value}.header`, { ref: itemRef.value }));
const description = computed(() => t(`press.${verb.value}.description`, { host: forge.value, base: pending?.item.pull?.base ?? `` }));
const confirmLabel = computed(() => (verb.value === `close` && body.value.trim() !== `` ? t(`press.close.withComment`) : t(`press.${verb.value}.confirm`)));
// A close takes the item off the forge's open list, so its confirm reads as a removal; a merge, a reopen and a comment add.
const destructive = computed(() => verb.value === `close`);
</script>

<template>
    <ConfirmDialog
        :open="pending !== undefined"
        :header="header"
        :description="description"
        :confirm-label="confirmLabel"
        :confirm-disabled="verb === `comment` && body.trim() === ``"
        :destructive="destructive"
        :size="words ? `md` : `sm`"
        @cancel="emit(`cancel`)"
        @confirm="emit(`confirm`, body)"
    >
        <p v-if="pending" class="truncate text-sm font-medium">{{ itemRef }} {{ pending.item.title }}</p>
        <ProseField v-if="words" v-model="body" :placeholder="t(`press.placeholder`)" class="rounded-md border border-line-subtle" />
        <LeaveAsk :when="pending !== undefined && words && body !== (pending.prefill ?? ``)" />
    </ConfirmDialog>
</template>
