<!-- One field of a capability's form, laid out inline or stacked per inlineField(). Its hint waits behind an (i) by the
     label: the form shows only what to answer. -->
<script setup lang="ts">
import type { CapabilityField } from "@intentic/extension-manifest";
import { Picker, SegmentedControl, StatusBadge, ToggleSwitch, ui, useDevice } from "@intentic/ui";
import type { HeldBeside } from "../../models/capabilities/form";
import type { ConfSummary } from "../../models/capabilities/normalize";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import FieldHint from "./FieldHint.vue";
import KeyValueField from "./KeyValueField.vue";

const t = useT();

const { field, values } = defineProps<{
    field: CapabilityField;
    /** The form's live answers: the row reads and writes its own key, reactivity is the caller's object. */
    values: Record<string, string>;
    inline: boolean;
    placeholder?: string | undefined;
    /** The red treatment: a malformed value, or a required box still empty after a refused submit. */
    alarm?: string | undefined;
    /** The muted "Required." for an empty box merely tabbed past. */
    quiet?: boolean;
    /** The green check for a value a rule can vouch for. */
    checked?: boolean;
    /** The container-reachable rewrite of a URL that points at localhost, offered as a one-click fix. */
    urlFix?: string | undefined;
    /** The one-line account of what a recognised paste was unpacked into. */
    note?: string | undefined;
    /** What a config blob was read as (WireGuard), warning when it is recognisably broken. */
    summary?: ConfSummary | undefined;
    /** What the connection holds for this box that the box does not show. */
    held?: HeldBeside | undefined;
    /** Where what this box takes is made. `narrow`: only on a pane too narrow for the column that otherwise says it (above @3xl it is hidden). */
    link?: { readonly url: string; readonly label: string; readonly narrow: boolean } | undefined;
}>();

const emit = defineEmits<{ edited: []; pasted: [event: ClipboardEvent]; left: []; fix: []; forget: [] }>();

// A phone's width holds two or three short words side by side. Longer choices broke onto a second line there, where the
// last one stood alone and read as a caption, so they open as a sheet instead.
const { mobile } = useDevice();
const ROW_LETTERS = 28;
const listsOptions = computed(
    () => mobile.value && (field.options ?? []).reduce((letters, option) => letters + option.label.length, 0) > ROW_LETTERS,
);

// The keyboard a phone brings up for it. What these boxes take is a name, an address or a key, never a sentence, so none
// starts with a capital or is corrected into a word.
const KEYBOARDS: readonly (readonly [RegExp, `numeric` | `email` | `url`])[] = [
    [/^port$|Port$/, `numeric`],
    [/email/i, `email`],
    [/url$/i, `url`],
];
const keyboard = computed(() => KEYBOARDS.find(([key]) => key.test(field.key))?.[1]);

// A field naming another connection lists the ones it may name (models/capabilities/tiles.ts `withConnectionPickers`),
// plus the name it already holds when that is none of them (a connection since renamed or removed), so an edit never
// silently drops it.
const connectionOptions = computed(() => {
    const options = field.options ?? [];
    const held = values[field.key] ?? ``;
    return held === `` || options.some((option) => option.value === held)
        ? options
        : [...options, { value: held, label: t(`capabilities.capabilityFieldRow.notConnected`, { name: held }) }];
});
const pickConnection = (event: Event): void => {
    // SAFETY: only the <select> below binds this handler, so its target is that select.
    values[field.key] = (event.target as HTMLSelectElement).value;
    emit(`edited`);
};
</script>

<template>
    <!-- A KEY=VALUE block as rows; it draws its own label and lines. -->
    <KeyValueField
        v-if="field.keyValue"
        :field="field"
        :values="values"
        :placeholder="placeholder"
        :alarm="alarm"
        @edited="emit('edited')"
        @left="emit('left')"
    />
    <!-- Keep answered fields beside their labels at the width of the answers. -->
    <label v-else-if="inline" class="flex items-center justify-between gap-4">
        <span class="min-w-0">
            <span class="ui-field-label">{{ field.label }}</span>
            <StatusBadge v-if="field.rebuild" variant="neutral" size="xs" :label="t(`capabilities.capabilityFieldRow.needsRebuild`)" class="ml-1.5" />
            <FieldHint v-if="field.hint" :label="field.label" :text="field.hint" />
        </span>
        <ToggleSwitch
            v-if="field.boolean"
            class="ui-switch-sm shrink-0"
            :model-value="values[field.key] === 'on'"
            :aria-label="field.label"
            @update:model-value="(value: boolean) => (values[field.key] = value ? 'on' : 'off')"
        />
        <SegmentedControl
            v-else
            class="shrink-0"
            :model-value="values[field.key] ?? ''"
            :options="[...(field.options ?? [])]"
            @update:model-value="values[field.key] = $event"
        />
    </label>
    <label v-else class="ui-field">
        <span class="ui-field-label">
            {{ field.label }}{{ field.optional ? t(`capabilities.capabilityFieldRow.optional`) : "" }}
            <StatusBadge v-if="field.rebuild" variant="neutral" size="xs" :label="t(`capabilities.capabilityFieldRow.needsRebuild`)" class="ml-1.5" />
            <!-- The check marks a value that passed the field's validation rule. -->
            <Icon v-if="checked" name="check-circle" class="ml-1 text-2xs text-success" />
            <FieldHint v-if="field.hint" :label="field.label" :text="field.hint" />
            <a
                v-if="link"
                :href="link.url"
                target="_blank"
                rel="noreferrer"
                class="float-right inline-flex items-center gap-1 font-normal text-link hover:underline"
                :class="link.narrow ? `@3xl:hidden` : ``"
            >
                {{ link.label }} <Icon name="external-link" class="text-2xs" />
            </a>
        </span>
        <!-- Another connection, picked by name; with none to pick, the line below says so instead of an empty list. -->
        <template v-if="field.connection">
            <select
                v-if="connectionOptions.length > 0"
                :value="values[field.key] ?? ''"
                :class="[ui.input(), alarm ? 'ui-field-error-box' : '']"
                @change="pickConnection"
                @blur="emit('left')"
            >
                <option v-for="option in connectionOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
            <span v-else class="flex items-center gap-1 text-2xs text-subtle">
                <Icon name="info-circle" class="text-2xs" />
                {{ t(`capabilities.capabilityFieldRow.noneToPick`) }}
            </span>
        </template>
        <Picker
            v-else-if="field.options && listsOptions"
            :model-value="values[field.key] ?? ''"
            :options="field.options.map((option) => ({ value: option.value, label: option.label }))"
            :header="field.label"
            :aria-label="field.label"
            class="w-full"
            @update:model-value="values[field.key] = $event ?? ''"
        />
        <SegmentedControl
            v-else-if="field.options"
            wrap
            :model-value="values[field.key] ?? ''"
            :options="[...field.options]"
            @update:model-value="values[field.key] = $event"
        />
        <textarea
            v-else-if="field.multiline"
            v-model="values[field.key]"
            :placeholder="placeholder"
            rows="6"
            spellcheck="false"
            autocapitalize="off"
            autocorrect="off"
            :class="[ui.input('font-mono resize-y'), alarm ? 'ui-field-error-box' : '']"
            @input="emit('edited')"
            @paste="emit('pasted', $event)"
            @blur="emit('left')"
        />
        <input
            v-else
            v-model="values[field.key]"
            :type="field.secret ? 'password' : 'text'"
            :autocomplete="field.secret ? 'off' : undefined"
            :inputmode="keyboard"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            :placeholder="placeholder"
            :class="[ui.input(), alarm ? 'ui-field-error-box' : '']"
            @input="emit('edited')"
            @paste="emit('pasted', $event)"
            @blur="emit('left')"
        />
        <!-- Field messages use one severity-ordered line below the control. -->
        <span v-if="alarm" class="ui-field-error">
            <Icon name="exclamation-triangle" class="text-2xs" />
            {{ alarm }}
        </span>
        <!-- Fix messages end in an action link. -->
        <span v-else-if="urlFix" class="flex flex-wrap items-center gap-x-1.5 text-2xs text-warning">
            <Icon name="exclamation-triangle" class="text-2xs" />
            {{ t(`capabilities.capabilityFieldRow.sandboxContainerLocalhostPoints`) }}
            <button type="button" :class="ui.textButton({ size: `xs` })" @click.prevent="emit('fix')">
                {{ t(`capabilities.capabilityFieldRow.useHostDockerInternal`) }}
            </button>
        </span>
        <span v-else-if="quiet" class="text-2xs text-subtle">{{ t(`capabilities.capabilityFieldRow.required`) }}</span>
        <span v-else-if="note" class="flex items-center gap-1 text-2xs text-success">
            <Icon name="check-circle" class="text-2xs" />
            {{ note }}
        </span>
        <span v-else-if="summary" class="flex items-center gap-1 text-2xs" :class="summary.warning ? 'text-warning' : 'text-muted'">
            <Icon :name="summary.warning ? 'exclamation-triangle' : 'check-circle'" class="text-2xs" :class="summary.warning ? '' : 'text-success'" />
            {{ summary.text }}
        </span>
        <span v-else-if="held" class="flex flex-wrap items-center gap-x-1.5 text-2xs text-subtle">
            {{ held.text }}
            <button v-if="held.forget" type="button" :class="ui.textButton({ size: `xs` })" @click.prevent="emit('forget')">
                {{ t(`ui.action.remove`) }}
            </button>
        </span>
    </label>
</template>
