<script setup lang="ts">
import { SYSTEM_PROMPT_MAX } from "@intentic/sandbox-contract/schemas/settings";
import { Button, Icon, MarkdownDocument, ui, useDevice } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useTrimmedDraft } from "../../../lib/useDraft";
import { holdPrompt, typedPrompt } from "./useRoleKit";

// A role's own prompt, read and written in one place: the text itself, folded to its first lines, which takes the caret
// where it is pressed. Saved by a press, not as it is typed like the rest of the page: every save is a commit of
// `.intentic/config` and a line in the audit, and every turn on the role reads the file live. So its Save, and what
// writing one costs, stand here only while there is something to save.

const t = useT();

const {
    roleId,
    saved,
    write,
    fresh = false,
} = defineProps<{
    /** Fixed for this document's life: the parent keys it by the role. */
    roleId: string;
    /** The prompt on disk. */
    saved: string;
    /** Writes it whole; throws to be refused. */
    write: (prompt: string) => Promise<unknown>;
    /** Just asked for, with nothing written: the caret goes straight in. */
    fresh?: boolean;
}>();

// Saved trimmed, so measured trimmed (useTrimmedDraft), or a save that landed would still read "Not saved yet".
const { draft, stored } = useTrimmedDraft(() => saved);
const kept = typedPrompt(roleId);
if (kept !== undefined) {
    draft.value = kept;
}
const dirty = computed(() => draft.value !== stored.value);
watch([draft, dirty], () => holdPrompt(roleId, dirty.value ? draft.value : undefined));

const saving = ref(false);
const refused = ref<string>();
const save = async (text: string): Promise<void> => {
    refused.value = undefined;
    saving.value = true;
    try {
        await write(text.trim());
        // Let go of here too: the watch above is gone if another tab was pressed while this was on its way.
        if (typedPrompt(roleId)?.trim() === text.trim()) {
            holdPrompt(roleId, undefined);
        }
        touching.value = false;
    } catch (error) {
        refused.value = noticeFrom(error, t(`sandbox.roleKitFields.couldntSavePrompt`)).detail;
    } finally {
        saving.value = false;
    }
};
const cancel = (): void => {
    refused.value = undefined;
    draft.value = saved;
    touching.value = false;
    unfolded.value = false;
};

// Folded by masking the document itself rather than painting a gradient over it, so the last lines dissolve into whatever
// ground the card has in every look. Measured, not guessed from its length, and again whenever its height changes.
const FADE = { maskImage: `linear-gradient(to bottom, black calc(100% - 4rem), transparent)` };
const box = ref<HTMLElement>();
const unfolded = ref(kept !== undefined);
const overflowing = ref(false);
const measure = (): void => {
    const element = box.value;
    // Unfolded, nothing overflows, so the last folded reading stands until it folds again.
    if (element !== undefined && !unfolded.value) {
        overflowing.value = element.scrollHeight > element.clientHeight + 1;
    }
};
watch(unfolded, () => void nextTick(measure));
// Writing in it unfolds it: the caret is never under a fade.
const unfold = (): void => {
    unfolded.value = true;
};

// A phone writes markdown as its source, which reads far worse than the rendered document: there it stays rendered until a
// tap on it asks to write. A pointer has the rendered surface that takes a caret, so it is always live.
const { mobile } = useDevice();
const touching = ref(false);
const surface = ref<InstanceType<typeof MarkdownDocument>>();
const touch = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : undefined;
    // A tap that followed a link, pressed a code block's button or selected words is reading, not asking to write.
    if (!mobile.value || touching.value || window.getSelection()?.toString() || target?.closest(`a, button`)) {
        return;
    }
    startWriting();
};
const startWriting = (): void => {
    touching.value = mobile.value;
    unfold();
    void nextTick(() => (mobile.value ? box.value?.querySelector(`textarea`)?.focus() : surface.value?.focus()));
};

const writing = computed(() => dirty.value || saving.value || touching.value || fresh);

let observer: ResizeObserver | undefined;
onMounted(() => {
    if (fresh) {
        startWriting();
    }
    measure();
    const content = box.value?.firstElementChild;
    if (content !== null && content !== undefined && typeof ResizeObserver !== `undefined`) {
        observer = new ResizeObserver(measure);
        observer.observe(content);
    }
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
    <div data-role-prompt>
        <!-- Folded, the document's own scroller is stopped too: a wheel over the fold moves the page, not lines under the fade. -->
        <div
            ref="box"
            class="overflow-hidden"
            :class="unfolded ? `` : `max-h-56 [&_.ui-doc-body]:overflow-hidden`"
            :style="overflowing && !unfolded ? FADE : undefined"
            @focusin="unfold"
            @click="touch"
        >
            <MarkdownDocument
                ref="surface"
                v-model="draft"
                frame="section"
                :editable="!mobile || touching"
                :stored="stored"
                :saving="saving"
                :save="writing ? `explicit` : `none`"
                :label="t(`sandbox.roleKitFields.rolesSystemPrompt`)"
                :max-chars="SYSTEM_PROMPT_MAX"
                :placeholder="t(`sandbox.roleKitFields.writeWhatRoleWho`)"
                @save="save"
            >
                <!-- What one costs is said over an empty one, and gives its place to the edit's own words once there are any. -->
                <template v-if="refused !== undefined || (writing && !dirty)" #note>
                    <span v-if="refused !== undefined" class="text-danger">{{ refused }}</span>
                    <template v-else>{{ t(`sandbox.roleKitFields.goesToo`) }}</template>
                </template>
                <template v-if="dirty || touching" #actions>
                    <Button size="small" tier="quiet" :label="t(`ui.action.cancel`)" :disabled="saving" @click="cancel" />
                </template>
            </MarkdownDocument>
        </div>
        <button
            v-if="overflowing && !writing"
            type="button"
            :class="ui.textButton({ tone: `quiet` })"
            class="mx-4 mb-1.5"
            :aria-expanded="unfolded"
            @click="unfolded = !unfolded"
        >
            {{ unfolded ? t(`ui.action.showLess`) : t(`ui.code.showAll`) }}
            <Icon :name="unfolded ? `chevron-up` : `chevron-down`" class="text-2xs" />
        </button>
    </div>
</template>
