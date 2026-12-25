<!-- The tick box, in PrimeVue's classes (`.p-checkbox`: its sheet is loaded in plugin.ts, primeng.css dresses it) but not its component, which cost ~200µs of script a box, five times the row it sits in: see Button.vue. -->
<script setup lang="ts">
import { computed, ref, useTemplateRef, watch, watchPostEffect } from "vue";
import Icon from "../primitives/Icon.vue";

defineOptions({ inheritAttrs: false });

const {
    modelValue,
    value,
    binary = false,
    indeterminate = false,
    disabled = false,
    readonly = false,
} = defineProps<{
    /** On or off with `binary`; without it, the list of the values ticked, this box's own `value` among them or not. */
    modelValue?: unknown;
    value?: unknown;
    binary?: boolean | undefined;
    /** Neither on nor off (some of what it stands for is): a press takes it to on. */
    indeterminate?: boolean | undefined;
    disabled?: boolean | undefined;
    readonly?: boolean | undefined;
    required?: boolean | undefined;
    invalid?: boolean | undefined;
    size?: `small` | `large` | undefined;
    /** The id of the input, for a `<label for>`. */
    inputId?: string | undefined;
    name?: string | undefined;
    tabindex?: number | string | undefined;
    ariaLabel?: string | undefined;
    ariaLabelledby?: string | undefined;
}>();
const emit = defineEmits<{
    // oxlint-disable-next-line typescript/no-explicit-any -- a boolean or a list of the caller's own values, as its v-model says.
    "update:modelValue": [value: any];
    "update:indeterminate": [value: boolean];
    change: [event: Event];
    focus: [event: FocusEvent];
    blur: [event: FocusEvent];
}>();

// Its own copies, so a press shows at once wherever the answer has to travel first; what the caller says next wins.
// Watches membership rather than deep-traversing the whole array, and costs nothing on a boolean model.
const model = ref<unknown>(modelValue);
const partly = ref(indeterminate);
watch(
    () => (binary ? modelValue : Array.isArray(modelValue) ? modelValue.includes(value) : modelValue),
    () => {
        model.value = modelValue;
    },
);
watch(
    () => indeterminate,
    (next) => {
        partly.value = next;
    },
);
// Reconciles optimistic state once an async save finishes disabling the box without changing the parent's model.
watch(
    () => disabled,
    (now, was) => {
        if (was && !now) {
            model.value = modelValue;
            partly.value = indeterminate;
        }
    },
);

const listed = (): readonly unknown[] => (Array.isArray(model.value) ? model.value : []);
const ticked = computed(() => !partly.value && (binary ? model.value === true : listed().includes(value)));

const input = useTemplateRef<HTMLInputElement>(`input`);
// A property the browser holds, with no attribute to write it as.
watchPostEffect(() => {
    if (input.value !== null) {
        input.value.indeterminate = partly.value;
    }
});

// HTML checkboxes ignore `readonly`, so block clicks/Space before the browser mutates `input.checked`.
const onClick = (event: MouseEvent): void => {
    if (disabled || readonly) {
        event.preventDefault();
    }
};

const flip = (event: Event): void => {
    if (disabled || readonly) {
        const target = event.target as HTMLInputElement;
        target.checked = ticked.value;
        target.indeterminate = partly.value;
        return;
    }
    const on = partly.value || !ticked.value;
    const next = binary ? on : on && !listed().includes(value) ? [...listed(), value] : listed().filter((entry) => entry !== value);
    if (partly.value) {
        partly.value = false;
        emit(`update:indeterminate`, false);
    }
    model.value = next;
    emit(`update:modelValue`, next);
    emit(`change`, event);
};
</script>

<template>
    <div
        class="p-checkbox p-component"
        :class="{
            'p-checkbox-checked': ticked,
            'p-disabled': disabled,
            'p-invalid': invalid,
            'p-checkbox-sm p-inputfield-sm': size === `small`,
            'p-checkbox-lg p-inputfield-lg': size === `large`,
        }"
        v-bind="$attrs"
    >
        <input
            :id="inputId"
            ref="input"
            type="checkbox"
            class="p-checkbox-input"
            :value="value"
            :name="name"
            :checked="ticked"
            :tabindex="tabindex"
            :disabled="disabled"
            :readonly="readonly"
            :required="required"
            :aria-labelledby="ariaLabelledby"
            :aria-label="ariaLabel"
            :aria-invalid="invalid || undefined"
            @click="onClick"
            @focus="emit(`focus`, $event)"
            @blur="emit(`blur`, $event)"
            @change="flip"
        />
        <div class="p-checkbox-box">
            <slot name="icon" :checked="ticked" :indeterminate="partly">
                <Icon v-if="ticked" name="check" class="p-checkbox-icon" />
                <Icon v-else-if="partly" name="minus" class="p-checkbox-icon" />
            </slot>
        </div>
    </div>
</template>
