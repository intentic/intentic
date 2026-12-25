<!-- What a role is for, in the one line a new chat is matched on: read whole, and changed where it is read. -->
<script setup lang="ts">
import { ProseField, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import SentenceExplainer from "./SentenceExplainer.vue";

const sentence = defineModel<string>({ required: true });

const t = useT();

// The contract's own limit (schemas/roles.ts `brief`), said only while the end of it is near and the caret is there.
const LIMIT = 200;
const NEAR = 40;
const writing = ref(false);
const left = computed(() => (writing.value && sentence.value.length > LIMIT - NEAR ? LIMIT - sentence.value.length : undefined));

// One line however it is written: a paste's line breaks are spaces, and Enter is "done", since there is no second line.
const text = computed({
    get: () => sentence.value,
    set: (typed: string) => {
        sentence.value = typed.replace(/\s*\n\s*/g, ` `);
    },
});
const done = (event: KeyboardEvent): void => {
    if (!event.isComposing && event.target instanceof HTMLElement) {
        event.preventDefault();
        event.target.blur();
    }
};
</script>

<template>
    <RowGroup :label="t(`sandbox.roleForm.what`)">
        <template #info><SentenceExplainer /></template>
        <template v-if="left !== undefined" #actions>
            <span class="text-2xs tabular-nums text-subtle" role="status">{{ t(`sandbox.roleIdentity.left`, { count: left }, left) }}</span>
        </template>
        <RowNote variant="block">
            <!-- Pulled out by the field's own inset, so the words start where the rows below start and the wash runs past them. -->
            <ProseField
                id="role-brief"
                v-model="text"
                class="-mx-2 -my-1.5 rounded-md transition-colors hover:bg-content/3"
                :maxlength="LIMIT"
                :placeholder="t(`sandbox.roleIdentity.placeholder`)"
                :aria-label="t(`sandbox.roleForm.what`)"
                @focus="writing = true"
                @blur="writing = false"
                @keydown.enter="done"
            />
        </RowNote>
    </RowGroup>
</template>
