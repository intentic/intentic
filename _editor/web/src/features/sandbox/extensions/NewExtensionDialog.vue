<script setup lang="ts">
import { type AgentRunChoice, Button, ui, Modal, Notice, useKeptForm } from "@intentic/ui";
import { computed, watch } from "vue";
import { useT } from "@intentic/ui/i18n";
import StartAgentButton from "../../../parts/fleet/StartAgentButton.vue";
import { type CreatedExtension, useExtensionCreation } from "./extensionCreation";

// Creates a running extension, not a project: the dialog only asks for a name, and further decisions are made by
// editing the two files it writes. Publisher defaults to `workspace`, a placeholder to replace before publishing
// under a real identity.

const t = useT();

const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ created: [CreatedExtension] }>();
const { create } = defineProps<{ create: (publisher: string, name: string) => Promise<CreatedExtension> }>();

// Mirrors the manifest schema's slug rule: `name` becomes a directory, so a rejected value can't be written.
const SLUG = /^[a-z0-9][a-z0-9-]*$/u;

// Put away half-filled, it opens on the same words; made, or cancelled, it starts empty again.
const { words, clear } = useKeptForm(`extensions.new`, () => ({ publisher: `workspace`, name: ``, wish: `` }));
// Kept in the operations ledger, not here: the creation writes a directory, hands the wish to an agent and reloads the
// host, and all three must happen whether or not this dialog, or the section behind it, is still open when the write
// lands (extensionCreation.ts).
const { creation, start } = useExtensionCreation((publisher, slug) => create(publisher, slug));
const busy = creation.busy;
const failure = creation.failure;

// A failure read here goes when the dialog does; one still running when it closes ends in the section's notice region instead.
watch(open, () => creation.dismiss());
const cancel = (): void => {
    clear();
    open.value = false;
};

// Trimmed before testing, and the trimmed value is what gets created: pasting a name is how a trailing space arrives,
// and refusing it without saying so reads as a broken button.
const cleanPublisher = computed(() => words.value.publisher.trim());
const cleanSlug = computed(() => words.value.name.trim());
const ready = computed(() => SLUG.test(cleanPublisher.value) && SLUG.test(cleanSlug.value));
// Which of the two boxes is wrong, said only once the box has something in it to be wrong about.
const slugProblem = (value: string): string | undefined =>
    value.length === 0 || SLUG.test(value) ? undefined : t(`sandbox.newExtensionDialog.slugRule`);
const publisherProblem = computed(() => slugProblem(cleanPublisher.value));
const nameProblem = computed(() => slugProblem(cleanSlug.value));

// A wish hands off to an ordinary agent chat, not an isolated run, since a first draft benefits from the author's
// corrections; `wish` is the author's own words, untouched, which extensionBrief turns into the agent's brief. Only the
// way to the new extension's page rides the emit, since it only matters to a reader still here.
const submit = async (run?: AgentRunChoice): Promise<void> => {
    // Re-entry drops: the keyboard path reaches this directly, and each call writes a directory.
    if (busy.value || !ready.value) {
        return;
    }
    const ended = await start(cleanPublisher.value, cleanSlug.value, words.value.wish.trim(), run);
    if (ended?.state === `done` && ended.value !== undefined) {
        creation.dismiss();
        clear();
        open.value = false;
        // allow(view-lifetime): the write, the agent and the host reload are the creation run's (extensionCreation.ts); the emit only reveals the new extension's page to a reader still on this section, and one who left has nothing to be shown.
        emit(`created`, ended.value);
    }
};
</script>

<template>
    <Modal
        v-model:open="open"
        size="md"
        :header="t(`sandbox.words.newExtension`)"
        :description="t(`sandbox.newExtensionDialog.writesWorkingExtensionInto`)"
    >
        <div class="flex flex-col gap-4">
            <div class="flex items-end gap-2">
                <label class="flex w-36 flex-col gap-1">
                    <span class="ui-field-label">{{ t(`sandbox.newExtensionDialog.publisher`) }}</span>
                    <input
                        v-model="words.publisher"
                        :class="ui.input()"
                        spellcheck="false"
                        @keydown.ctrl.enter.prevent="submit()"
                        @keydown.meta.enter.prevent="submit()"
                    />
                </label>
                <span class="pb-2 text-subtle">.</span>
                <label class="flex flex-1 flex-col gap-1">
                    <span class="ui-field-label">{{ t(`shared.name`) }}</span>
                    <input v-model="words.name" :class="ui.input()" placeholder="release-notes" spellcheck="false" autofocus @keyup.enter="submit()" />
                </label>
            </div>
            <!-- The rule at rest; once a box holds something that breaks it, the same line names which box and turns
                 to a warning, rather than leaving Create greyed out with nothing pointing at the cause. -->
            <span v-if="publisherProblem || nameProblem" class="text-2xs text-warning">
                {{ publisherProblem ? t(`sandbox.newExtensionDialog.publisher`) : t(`shared.name`) }}:
                {{ publisherProblem ?? nameProblem }}
            </span>
            <span v-else class="text-2xs text-subtle">
                {{ t(`sandbox.newExtensionDialog.lowerCaseDigitsHyphens`) }}
                <template v-if="ready"
                    >{{ t(`sandbox.newExtensionDialog.listed`) }} <code class="ui-code">{{ cleanPublisher }}.{{ cleanSlug }}</code
                    >.</template
                >
            </span>

            <!-- Optional, and last: empty leaves a stub to edit by hand, filled starts an agent on it before dialog closes.
                 Enter breaks its line, so Ctrl+Enter (⌘+Enter) is Create's here and in the publisher box; the name's Enter
                 already is. -->
            <label class="flex flex-col gap-1">
                <span class="ui-field-label">{{ t(`sandbox.newExtensionDialog.whatShouldDo`) }}</span>
                <textarea
                    v-model="words.wish"
                    :class="ui.input()"
                    rows="3"
                    :placeholder="t(`sandbox.newExtensionDialog.showWhatShippedWeek`)"
                    @keydown.ctrl.enter.prevent="submit()"
                    @keydown.meta.enter.prevent="submit()"
                ></textarea>
                <span class="text-2xs text-subtle">
                    {{ t(`sandbox.newExtensionDialog.optionalSayInOwn`) }}
                </span>
            </label>

            <Notice v-if="failure" :of="failure" />
        </div>

        <template #footer>
            <Button :label="t(`ui.action.cancel`)" tier="quiet" @click="cancel" />
            <Button v-if="words.wish.trim() === ``" tier="accent" :label="t(`ui.action.create`)" :loading="busy" :disabled="!ready" @click="submit()">
                <template #icon><Icon name="plus" /></template>
            </Button>
            <StartAgentButton
                v-else
                size="normal"
                tier="accent"
                icon="plus"
                :label="t(`sandbox.newExtensionDialog.createStart`)"
                :loading="busy"
                :disabled="!ready"
                @run="(run) => submit(run)"
            />
        </template>
    </Modal>
</template>
