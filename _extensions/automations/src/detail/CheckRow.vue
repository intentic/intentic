<!-- What decides whether a fire goes ahead, one line until it is opened: the command it runs first, or the check the sandbox
     makes itself. Opened, the command is written where it is read and typing in it moves nothing around it; under either is
     its last answer whole, which is the woken agent's to read and so nowhere else on the page. -->
<script setup lang="ts">
import type { Automation, AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { CodeField, CopyButton, DisclosureRow } from "@intentic/extension-ui";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useAutomationPatch } from "../properties/useAutomationPatch";
import { useWatchKinds } from "../catalog";
import { since } from "../cronSchedule";
import { firstLineOf } from "../shelves/grouping";
import { sourceLabel } from "../watch";
import { t } from "../i18n.js";

const props = defineProps<{ automation: AutomationSummary }>();

const open = ref(false);
const kinds = useWatchKinds();
const stored = computed(() => props.automation.guard ?? ``);
const checks = computed(() => (props.automation.source === undefined ? firstLineOf(stored.value) : sourceLabel(props.automation.source, kinds.value)));
// Why it held back when it did, else what it passed with.
const answer = computed(() => (props.automation.watch?.waiting ?? props.automation.watch?.value ?? ``).trim());

// The command on screen: seeded from what is stored, and following a change made elsewhere only while it holds nothing of
// the reader's own. A ready-made check (a package, a release, a page) is a choice of kind and target, which the full editor
// asks for in its own fields; the daemon refuses a command beside one, so there is no command to write then.
const draft = ref(stored.value);
let seeded = stored.value;
watch(stored, (guard) => {
    if (draft.value.trim() === seeded.trim()) {
        draft.value = guard;
    }
    seeded = guard;
});
const dirty = computed(() => draft.value.trim() !== stored.value.trim());

// "Saved" is a recent event, not a standing fact, so it shows for a moment after a write lands and then goes.
const justSaved = ref(false);
let savedTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(savedTimer));

// Written when the reader leaves the field or presses Enter, never mid-word: a half-typed command would be what the next
// fire runs. Blank removes the check, so every fire goes ahead; a fire on change needs a check to compare, so it goes too,
// as the full editor does.
const { patch, error, saving } = useAutomationPatch(computed(() => props.automation));
const save = async (): Promise<void> => {
    if (!dirty.value || saving.value) {
        return;
    }
    const guard = draft.value.trim();
    const saved = await patch((current) => {
        const next: Automation = { ...current, guard };
        if (guard === ``) {
            delete next.guard;
            delete next.fireOn;
        }
        return next;
    });
    if (saved) {
        justSaved.value = true;
        clearTimeout(savedTimer);
        savedTimer = setTimeout(() => (justSaved.value = false), 2000);
    }
};
// Esc puts back what is stored, and leaves the field without writing anything.
const revert = (event: KeyboardEvent): void => {
    draft.value = stored.value;
    error.value = undefined;
    if (event.target instanceof HTMLElement) {
        event.target.blur();
    }
};
// Enter writes it; Shift+Enter is the rare second line. A key that only composes a character is not a press.
const enter = (event: KeyboardEvent): void => {
    if (event.shiftKey || event.isComposing) {
        return;
    }
    event.preventDefault();
    void save();
};

// One line under the field, there only while it has something to say, worst news first.
const foot = computed<{ text: string; tone: string } | undefined>(() => {
    if (error.value !== undefined) {
        return { text: error.value, tone: `text-danger` };
    }
    if (saving.value && dirty.value) {
        return { text: t(`checkSection.saving`), tone: `text-subtle` };
    }
    if (dirty.value) {
        return { text: `${t(`checkSection.hint`)} ${t(`checkSection.keys`)}`, tone: `text-subtle` };
    }
    return justSaved.value ? { text: t(`checkSection.saved`), tone: `text-success` } : undefined;
});
</script>

<template>
    <DisclosureRow v-model:open="open" :title="t(`checkSection.check`)">
        <template v-if="!open" #description>
            <code v-if="automation.guard" class="font-mono">{{ checks }}</code>
            <template v-else>{{ checks || t(`automationFields.conditionCaption.none`) }}</template>
        </template>
        <template v-if="open && automation.guard" #control>
            <CopyButton :text="automation.guard" :aria-label="t(`checkSection.copy`)" />
        </template>

        <template #below>
            <div class="flex flex-col gap-1.5">
                <span v-if="automation.source" class="text-sm text-content">{{ checks }}</span>
                <template v-else>
                    <!-- The block a command is read in, with a caret: the same ground and rim as a code block at rest, the field's
                         own rim colour under a pointer or a caret. -->
                    <CodeField
                        v-model="draft"
                        class="rounded-md border border-line bg-canvas transition-colors hover:border-line-strong focus-within:border-line-strong"
                        lang="bash"
                        rows="1"
                        :placeholder="t(`automationFields.conditionCaption.none`)"
                        :aria-label="t(`checkSection.check`)"
                        @blur="save"
                        @keydown.enter="enter"
                        @keydown.esc="revert"
                    />
                    <p v-if="foot" class="text-xs break-words" :class="foot.tone">{{ foot.text }}</p>
                </template>

                <template v-if="automation.watch && answer !== ``">
                    <span class="mt-2 text-xs text-subtle">{{ t(`checkSection.lastAnswer`, { when: since(automation.watch.checkedAt) }) }}</span>
                    <pre class="max-h-32 overflow-auto font-mono text-2xs break-words whitespace-pre-wrap text-muted">{{ answer }}</pre>
                </template>
            </div>
        </template>
    </DisclosureRow>
</template>
