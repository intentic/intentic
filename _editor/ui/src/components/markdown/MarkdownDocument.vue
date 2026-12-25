<!-- The one surface a markdown config is authored on, wherever in the product. -->
<script setup lang="ts">
import type { Receipt } from "@intentic/extension-api";
import { computed, onBeforeUnmount, ref, useSlots } from "vue";
import { useDevice } from "../../composables/useDevice.js";
import { isSendKey } from "../../lib/input/keys.js";
import type { MarkdownDecorator } from "../../markdown/render.js";
import Button from "../primitives/Button.vue";
import { useT } from "../../i18n/index.js";
import CodeField from "../forms/CodeField.vue";
import { ROW_BLOCK_PAD, ROW_TIERS, useRowDensity } from "../rows/row.js";
import Markdown from "./Markdown.vue";
import MarkdownDocumentSurface from "./MarkdownDocumentSurface.vue";
import { type SavePolicy, useSaveDraft } from "./markdownDocument.js";

const t = useT();

const {
    editable = false,
    save: policy = `auto`,
    saving = false,
    placeholder = ``,
    frame = `none`,
    label,
    stored,
    maxChars,
    readOnlyReason,
    decorate,
    draftKey,
    write,
    failure,
    receipt,
} = defineProps<{
    /** May this reader write to it at all. False renders the document and nothing else. */
    editable?: boolean;
    /** When this document gets written (see SavePolicy). */
    save?: SavePolicy;
    /** The write is in flight. Drives the status line; the caller owns the request. */
    saving?: boolean;
    /**
     * Where this document's edge comes from. `none`: the caller's box draws it, or nothing does — a field shell
     * around a form's document, a dialog's reading pane. `section`: the document IS a <RowGroup>'s body, so it
     * takes the card's own ground and the only rule drawn is the one over its footer. A document is never a
     * field: a second frame inside the card it already sits on reads as a hole punched in the section.
     */
    frame?: `none` | `section`;
    /** The document on disk; what "unsaved" and a no-op save are measured against. Omit only if unknown. */
    stored?: string;
    /** Longest the document may be, if enforced downstream; shown near the ceiling, never a hard `maxlength`. */
    maxChars?: number;
    placeholder?: string;
    /** What a screen reader calls this document. */
    label?: string;
    /** Why it cannot be edited, when that is worth saying. Shown under the document. */
    readOnlyReason?: string;
    /** A pass over the rendered DOM before it lands: the app uses it to linkify file mentions. */
    decorate?: MarkdownDecorator;
    /**
     * Names the document (`automations/<id>/prompt`), so that under `auto` its writes are the kit's, not this surface's
     * (markdownDocument.ts): they go through `write` from module scope, leaving or closing the page sends the last of
     * them, and a refusal keeps the text for the next surface on the key. Needs `write`; `save` is then not emitted.
     */
    draftKey?: string;
    /** Writes the text whole; throws to be refused. May run after this surface is gone, so it reads nothing of it. */
    write?: (text: string) => Promise<void>;
    /** The app's sentence for a refused held write; the refusal's own message is what the foot shows. */
    failure?: string;
    /** Says a refusal that landed with no surface open on `draftKey` (an extension's `notify.queue`). */
    receipt?: (receipt: Receipt) => void;
}>();

const emit = defineEmits<{
    /** The document changed. Fires as it is typed; `save` is what means "write this". */
    change: [value: string];
    /** Write this text. Debounced under `auto`, from the button, Ctrl-S or Ctrl+Enter under `explicit`. */
    save: [value: string];
}>();

// A model: the caller seeds, follows and reads it through one binding; the surface reconciles edits itself.
const doc = defineModel<string>({ required: true });

const { mobile } = useDevice();

// Past the cap a write can only be refused downstream, so it is never sent: Save rests, Ctrl-S and `auto` write nothing,
// and the foot says by how much to cut instead of letting a press fail with the text quietly put back.
const over = computed(() => (maxChars === undefined ? 0 : Math.max(0, doc.value.length - maxChars)));

// Save timing lives in markdownDocument.ts: none of its decisions require mounting a `contenteditable`.
const { dirty, status, failure: refused, kept, touched, commit, leave } = useSaveDraft({
    policy: () => policy,
    text: () => doc.value,
    stored: () => stored,
    saving: () => saving,
    write: (text) => emit(`save`, text),
    fits: () => over.value === 0,
    held:
        write === undefined
            ? undefined
            : {
                  key: () => draftKey,
                  options: {
                      write: (text) => (write === undefined ? Promise.resolve() : write(text)),
                      failed: () => failure ?? t(`ui.markdownDocument.couldntSave`),
                      receipt: (said) => receipt?.(said),
                  },
              },
});

// A write still on its way, or refused while no surface was open on the key, carries what was typed: that is the text.
const carried = kept();
if (carried !== undefined && carried !== doc.value) {
    doc.value = carried;
}

const onChange = (value: string): void => {
    doc.value = value;
    emit(`change`, value);
    touched();
};

// Ctrl+Enter (⌘+Enter) is Save's under `explicit`, as Ctrl-S is, from the surface and the phone's textarea alike. Under
// the other policies there is no Save here, so the chord goes on to whatever the caller wraps the document in.
const onSendKey = (event: KeyboardEvent): void => {
    if (policy === `explicit` && editable && isSendKey(event)) {
        event.preventDefault();
        commit();
    }
};

// Whether the reader is actually typing into it: the host's permission, and a surface that can take a caret.
const writing = computed(() => editable && !mobile.value);

// Panel close, route change, unmount all arrive here as one thing, flushing the last sentence under `auto`.
onBeforeUnmount(leave);

// Count shown only near the ceiling, since an always-visible number goes unread; once over the cap it says how much.
const NEAR = 0.95;
const count = computed(() => {
    if (maxChars === undefined || doc.value.length < maxChars * NEAR) {
        return undefined;
    }
    return over.value > 0
        ? t(`ui.markdownDocument.overLimit`, { over: over.value, max: maxChars }, over.value)
        : `${doc.value.length} / ${maxChars}`;
});

// Whether the foot row is shown at all; a read-only document has nothing to report and no button to press.
const slots = useSlots();
const foot = computed(
    () =>
        editable &&
        (status.value !== `` || count.value !== undefined || policy === `explicit` || slots[`note`] !== undefined || slots[`actions`] !== undefined),
);

// A section-framed document is a region on a list's surface, so it reads the group's tier the way <RowNote> does
// rather than picking a padding of its own.
const tier = useRowDensity(() => undefined);
const section = computed(() => frame === `section`);

const surface = ref<InstanceType<typeof MarkdownDocumentSurface>>();
/** The text as the surface currently holds it, which is ahead of the model only mid-keystroke. */
const text = (): string => surface.value?.text() ?? doc.value;

/** Where the source between two offsets is drawn, while the document is one to type in; undefined otherwise. */
const placeOf = (start: number, end: number): ReturnType<NonNullable<typeof surface.value>[`placeOf`]> | undefined => surface.value?.placeOf(start, end);

defineExpose({ text, commit, placeOf, focus: (point?: { readonly x: number; readonly y: number }): void => surface.value?.focus(point), dirty, status });
</script>

<template>
    <div class="flex min-w-0 flex-col" :class="{ 'ui-doc-section': section }" @keydown="onSendKey">
        <!-- `display: contents` without a section frame: the branches keep the root as their flex parent, so a caller's
             own height still lands on the document rather than on a box wrapped round it. -->
        <div :class="section ? [`ui-doc-body ui-softscroll flex min-w-0 flex-col`, ROW_BLOCK_PAD[tier]] : `contents`">
            <!-- Same document, twice over, in the same type rules, so switching between reading and writing moves nothing and neither sets its own measure. -->
            <!-- `flex-1` on all three branches, so a caller's minimum height goes to the document, not the column holding it. -->
            <MarkdownDocumentSurface
                v-if="writing"
                ref="surface"
                class="min-w-0 flex-1"
                :source="doc"
                :decorate="decorate"
                :placeholder="placeholder"
                :aria-label="label ?? t(`ui.markdownDocument.document`)"
                @change="onChange"
                @save="commit"
            />
            <!-- Phones use the source textarea for reliable touch editing. -->
            <CodeField
                v-else-if="editable"
                :model-value="doc"
                lang="markdown"
                :placeholder="placeholder"
                :aria-label="label ?? t(`ui.markdownDocument.document`)"
                class="min-w-0 flex-1"
                @update:model-value="onChange"
                @keydown.ctrl.s.prevent="commit"
                @keydown.meta.s.prevent="commit"
            />
            <!-- Nothing to type into: the document, or a sentence rather than an empty pane. -->
            <Markdown v-else-if="doc.trim() !== ``" :source="doc" :decorate="decorate" class="min-w-0 flex-1" />
            <p v-else class="flex-1 py-2 text-xs text-subtle">{{ placeholder }}</p>

            <!-- Why you cannot write here, said where somebody would try it; absent when the answer is obvious. -->
            <p v-if="readOnlyReason !== undefined && !editable" class="mt-2 text-2xs text-subtle">{{ readOnlyReason }}</p>
        </div>

        <!-- Caller's note on the left, the app's draft status on the right, one row for every surface; absent entirely when there's nothing to say. -->
        <!-- Under a section frame this is the card's own action bar: outside the scroller, so Save never leaves with the text. -->
        <div
            v-if="foot"
            class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
            :class="section ? [`border-t border-line-subtle`, ROW_TIERS[tier].pad] : `mt-2`"
        >
            <span class="min-w-0 text-2xs text-subtle"><slot name="note" /></span>
            <!-- To the end even where the note leaves it a line of its own, which is every phone. -->
            <span class="ml-auto flex shrink-0 items-center gap-2">
                <span v-if="count !== undefined" class="text-2xs tabular-nums" :class="over > 0 ? `text-danger` : `text-muted`">{{ count }}</span>
                <span
                    v-if="status !== ``"
                    class="text-2xs"
                    :class="refused !== undefined ? `text-danger` : status === t(`ui.markdownDocument.saved`) ? `text-success` : `text-subtle`"
                    >{{ status }}</span
                >
                <slot name="actions" />
                <!-- Always on screen under `explicit`, not appearing on dirty, since a control that materializes gets pressed by accident; disabled instead. -->
                <Button
                    tier="accent"
                    v-if="policy === `explicit`"
                    :label="t(`ui.action.save`)"
                    size="small"
                    :disabled="!dirty || saving || over > 0"
                    :loading="saving"
                    @mousedown.prevent
                    @click="commit"
                />
            </span>
        </div>
    </div>
</template>
