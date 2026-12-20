<!-- How long a draft lasts, the page's third axis, in a line ("Forever", "Until it fires", "Until Nov 4, 09:00"); pressed, the panel where that is chosen. -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { lastsWords } from "../axes/axesWords";
import PropertyPopover from "../properties/PropertyPopover.vue";
import PropertyRow from "../properties/PropertyRow.vue";
import { EDITABLE_VALUE } from "../properties/propertyLook";
import EndsFields from "../schedule/EndsFields.vue";
import type { AutomationFormState } from "../useAutomationForm";
import { t } from "../i18n.js";

const props = defineProps<{ state: AutomationFormState }>();
const { form, expiresAt, expiresError, touched, markTouched } = props.state;

// Said as an opened automation says it (properties/LastsProperty.vue), from what the form holds now.
const said = computed(() => {
    const dated = form.expiresAt !== `` && !Number.isNaN(expiresAt.value);
    const lasts = form.stopAfterFirst ? (`until-fires` as const) : (`forever` as const);
    return lastsWords(dated ? { when: `schedule`, runs: `agent`, lasts, endsAt: expiresAt.value } : { when: `schedule`, runs: `agent`, lasts });
});
const shownError = computed(() => (touched.has(`expiresAt`) ? expiresError.value : undefined));

const anchor = ref<HTMLElement>();
const open = ref(false);
let before = { stopAfterFirst: form.stopAfterFirst, expiresAt: form.expiresAt };
const begin = (): void => {
    before = { stopAfterFirst: form.stopAfterFirst, expiresAt: form.expiresAt };
    open.value = true;
};
const cancel = (): void => {
    Object.assign(form, before);
};
</script>

<template>
    <PropertyRow :label="t(`axes.lasts`)">
        <button ref="anchor" type="button" :class="EDITABLE_VALUE" class="text-sm text-content" :aria-label="t(`axes.change`, { now: said })" @click="begin">
            {{ said }}
            <span v-if="shownError" class="text-xs text-danger">{{ shownError }}</span>
        </button>

        <PropertyPopover v-model="open" :anchor="anchor" :header="t(`axes.lasts`)" @save="open = false" @cancel="cancel">
            <EndsFields
                v-model:stop-after-first="form.stopAfterFirst"
                v-model:expires-at="form.expiresAt"
                :at="expiresAt"
                :error="expiresError"
                @update:expires-at="markTouched(`expiresAt`)"
            />
        </PropertyPopover>
    </PropertyRow>
</template>
