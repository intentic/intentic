<!-- The reader's own commit name and address, as one row of Commit author: read where it stands, changed in a panel hanging off it. -->
<script setup lang="ts">
import { type CommitAttribution, type GitPerson, GitPersonSchema } from "@intentic/sandbox-contract/schemas/settings";
import { Button, Notice, ResponsiveOverlay, Row, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { type ComponentPublicInstance, computed, inject, nextTick, ref, watch } from "vue";
import { COMMIT_IDENTITY_KEY, useCommitIdentity } from "../../../../models/sandbox/useCommitIdentity";

// Each person's own (settings.commitIdentity), never their sign-in address, since a pushed commit publishes it for good.
// Until 2026-12-09 this was a row of two empty fields that stayed open after a save, with the connected account's
// suggestion a bordered line under it that read as a setting of its own. Now the row says the value (or that there is
// none, and what that means), the suggestion is part of the same row, and the fields open only to change it.

const { attribution } = defineProps<{ attribution: CommitAttribution }>();

const t = useT();
const { supported, state, setIdentity, saving, saveRefusal, refusal } = inject(COMMIT_IDENTITY_KEY, useCommitIdentity, true);

const kept = computed(() => state.value?.identity);
// The owner's connected git account, offered while they have set nothing; its noreply address where the account keeps its
// own private. Never typed into the fields: it is saved only by the press that names it, so nothing unchosen reaches history.
const suggested = computed(() => (kept.value === undefined ? state.value?.suggested : undefined));
// Under `intentic` commits name nobody, so the address is kept but not used, and nothing here asks to be done first.
const used = computed(() => attribution !== `intentic`);

const description = computed(() => {
    if (state.value === undefined) {
        return undefined;
    }
    if (!used.value) {
        return t(`sandbox.agentCommitAuthor.unused`);
    }
    return kept.value === undefined ? t(`sandbox.agentCommitAuthor.notSet`) : undefined;
});

// The panel hangs off whichever press opened it: the value, "Type another" beside the suggestion, or "Set".
const anchor = ref<HTMLElement>();
const setAnchor = (el: Element | ComponentPublicInstance | null): void => {
    if (el instanceof HTMLElement) {
        anchor.value = el;
    }
};
const open = ref(false);
const form = ref<HTMLFormElement>();
const name = ref(``);
const email = ref(``);

// Opened on what is kept, or empty: a suggestion is never put in the fields.
const edit = (): void => {
    name.value = kept.value?.name ?? ``;
    email.value = kept.value?.email ?? ``;
    open.value = true;
};
// The panel is drawn on open, outside this component's box, so `autofocus` never fires there: the first field takes the caret here.
watch(open, async (now) => {
    if (now) {
        await nextTick();
        form.value?.querySelector<HTMLInputElement>(`input`)?.focus();
    }
});

// Sent as the daemon keeps it, trimmed, and only when it differs from what is kept and the contract's own rule takes it,
// so Save is never a write bound to be refused.
const typed = computed((): GitPerson => ({ name: name.value.trim(), email: email.value.trim() }));
const savable = computed(
    () => GitPersonSchema.safeParse(typed.value).success && (typed.value.name !== kept.value?.name || typed.value.email !== kept.value?.email),
);
// Closes once kept; a refusal leaves it open with what was typed and the daemon's words under the fields.
const write = (identity: GitPerson | null): void => {
    if (saving.value) {
        return;
    }
    void setIdentity(identity).then((ok) => {
        if (ok) {
            open.value = false;
        }
    });
};
const save = (): void => {
    if (savable.value) {
        write(typed.value);
    }
};
const useSuggested = (): void => {
    if (suggested.value !== undefined) {
        write(suggested.value);
    }
};

// A refusal is said in the panel while it is open (where it was typed), else under the row: a failed read, or a press on
// the suggestion that the daemon refused.
const rowRefusal = computed(() => (open.value ? undefined : refusal.value));
</script>

<template>
    <!-- compat(daemon<1.395.0): the settings.commitIdentity routes. An older daemon keeps no commit identity, so it is not offered. -->
    <template v-if="supported">
        <Row icon="user" :title="t(`sandbox.agentCommitAuthor.yours`)" :description indent data-commit-identity>
            <template v-if="state === undefined || kept !== undefined || suggested === undefined" #control>
                <span v-if="state === undefined" class="skeleton block h-5 w-40 rounded" aria-hidden="true" />
                <!-- The value is the press that changes it, as a profile's facts are: no box at rest, the wash on hover. Pulled out by its
                     own padding so the words keep the row's edge, and allowed that much wider than its cluster, or it clips them. -->
                <button
                    v-else-if="kept !== undefined"
                    :ref="setAnchor"
                    type="button"
                    :aria-label="t(`sandbox.agentCommitAuthor.change`)"
                    :aria-expanded="open"
                    class="-mx-2 flex min-w-0 max-w-[calc(100%+1rem)] cursor-pointer flex-col items-end rounded-md px-2 py-1 text-right transition-colors hover:bg-content/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary-500"
                    data-commit-identity-value
                    @click="edit"
                >
                    <span class="max-w-full truncate text-sm text-content">{{ kept.name }}</span>
                    <span class="max-w-full truncate text-xs text-muted">{{ kept.email }}</span>
                </button>
                <span v-else :ref="setAnchor" class="inline-flex">
                    <Button :label="t(`sandbox.agentCommitAuthor.set`)" size="small" :tier="used ? `accent` : `boring`" @click="edit" />
                </span>
            </template>

            <!-- Part of this row, starting under its title: the same question's quickest answer, not a setting of its own. The
                 sentence keeps a readable width and the buttons take a line of their own under it before squeezing it. -->
            <template v-if="suggested !== undefined" #below>
                <div class="flex flex-wrap items-center gap-x-3 gap-y-2" data-commit-identity-suggested>
                    <i18n-t keypath="sandbox.agentCommitAuthor.suggested" tag="p" scope="global" class="min-w-56 flex-1 break-words text-xs text-muted">
                        <template #name
                            ><span class="text-content">{{ suggested.name }}</span></template
                        >
                        <template #email
                            ><span class="text-content">{{ suggested.email }}</span></template
                        >
                    </i18n-t>
                    <div class="flex items-center gap-2">
                        <span :ref="setAnchor" class="inline-flex">
                            <Button :label="t(`sandbox.agentCommitAuthor.typeAnother`)" size="small" tier="boring" :disabled="saving" @click="edit" />
                        </span>
                        <Button
                            :label="t(`sandbox.agentCommitAuthor.useSuggested`)"
                            size="small"
                            :tier="used ? `accent` : `boring`"
                            :loading="saving && !open"
                            :disabled="saving"
                            @click="useSuggested"
                        />
                    </div>
                </div>
            </template>
        </Row>
        <RowNote v-if="rowRefusal !== undefined" variant="block"><Notice :of="rowRefusal" /></RowNote>

        <ResponsiveOverlay
            v-model="open"
            :anchor
            :header="t(`sandbox.agentCommitAuthor.yours`)"
            side="bottom"
            cross="end"
            panel-class="w-pop-sm"
            padded
            titled
        >
            <form ref="form" class="flex flex-col gap-3" data-commit-identity-editor @submit.prevent="save">
                <label class="flex flex-col gap-1">
                    <span class="ui-field-label">{{ t(`sandbox.agentCommitAuthor.name`) }}</span>
                    <input v-model="name" type="text" autocomplete="name" spellcheck="false" maxlength="120" :class="ui.input({ size: `sm` })" />
                </label>
                <label class="flex flex-col gap-1">
                    <span class="ui-field-label">{{ t(`sandbox.agentCommitAuthor.email`) }}</span>
                    <input v-model="email" type="email" autocomplete="email" spellcheck="false" maxlength="254" :class="ui.input({ size: `sm` })" />
                    <!-- Where the address is typed, the one thing to know before typing it. -->
                    <span class="text-2xs text-subtle">{{ t(`sandbox.agentCommitAuthor.emailNote`) }}</span>
                </label>
                <Notice v-if="saveRefusal !== undefined" :of="saveRefusal" />
                <div class="flex items-center gap-2">
                    <!-- Starts a removal, so quiet and danger-toned, apart from the pair that keeps or drops the edit. -->
                    <Button
                        v-if="kept !== undefined"
                        :label="t(`sandbox.agentCommitAuthor.forget`)"
                        size="small"
                        tier="quiet"
                        tone="danger"
                        :disabled="saving"
                        data-commit-identity-forget
                        @click="write(null)"
                    />
                    <span class="flex-1" />
                    <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="open = false" />
                    <Button type="submit" tier="accent" size="small" :label="t(`ui.action.save`)" :loading="saving" :disabled="!savable || saving" />
                </div>
            </form>
        </ResponsiveOverlay>
    </template>
</template>
