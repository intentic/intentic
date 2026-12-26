<!-- The way past a part of the sandbox its organisation holds: ask its admins to open it, in a word or two of why, and
     then how that stands. The ask lives in the policy the sandbox holds (useOrgPolicy.ts), so every window shows the
     same answer, and the part itself opens when they agree. -->
<script setup lang="ts">
import type { OrgSection } from "@intentic/sandbox-contract/schemas/organisation";
import { Button, Icon, ui } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, nextTick, ref, useTemplateRef } from "vue";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { askOrg, useOrgPolicy } from "../../client/sandbox/access/useOrgPolicy";

const {
    section,
    org,
    tier = `boring`,
    small = false,
} = defineProps<{
    section: OrgSection;
    org: string;
    tier?: `accent` | `boring`;
    small?: boolean;
}>();

const { askOf } = useOrgPolicy();
// A sandbox from before asks existed holds the part all the same: nothing is offered that it would not take.
const offered = computed(() => supportsRoute(`org.ask`));
const asked = computed(() => askOf(section));
const waiting = computed(() => asked.value !== undefined && asked.value.answer === undefined);
const refused = computed(() => {
    const { value } = asked;
    if (value?.answer !== `declined`) {
        return undefined;
    }
    return value.note === undefined ? t(`common.access.org.declined`, { org }) : t(`common.access.org.declinedNote`, { org, note: value.note });
});

const writing = ref(false);
const why = ref(``);
const field = useTemplateRef<HTMLInputElement>(`field`);
const start = async (): Promise<void> => {
    writing.value = true;
    await nextTick();
    field.value?.focus();
};

const asking = ref(false);
const failure = ref<string>();
const send = async (): Promise<void> => {
    if (asking.value) {
        return;
    }
    asking.value = true;
    failure.value = undefined;
    try {
        await askOrg(section, why.value.trim());
        writing.value = false;
        why.value = ``;
    } catch {
        failure.value = t(`common.access.org.failed`, { org });
    } finally {
        asking.value = false;
    }
};
</script>

<template>
    <template v-if="offered">
        <span v-if="waiting" class="inline-flex min-w-0 items-center gap-2 text-xs text-muted">
            <Icon name="clock" aria-hidden="true" class="shrink-0" />{{ t(`common.access.org.waiting`, { org }) }}
        </span>
        <form v-else-if="writing" class="flex min-w-0 flex-1 basis-64 items-center gap-2" @submit.prevent="send">
            <input
                ref="field"
                v-model="why"
                type="text"
                maxlength="280"
                :placeholder="t(`common.access.org.why`)"
                :aria-label="t(`common.access.org.why`)"
                :class="ui.input({ size: `sm` }, `min-w-0 max-w-96 flex-1`)"
                @keydown.esc.stop="writing = false"
            />
            <Button type="submit" tier="accent" size="small" class="shrink-0" :label="t(`common.access.org.send`)" :loading="asking" />
        </form>
        <template v-else>
            <span v-if="refused !== undefined" class="min-w-0 text-xs text-muted">{{ refused }}</span>
            <Button :tier="tier" :size="small ? `small` : undefined" class="shrink-0 whitespace-nowrap" @click="start">{{
                refused === undefined ? t(`common.access.org.ask`) : t(`common.access.org.again`)
            }}</Button>
        </template>
        <span v-if="failure !== undefined" role="alert" class="text-2xs text-danger">{{ failure }}</span>
    </template>
</template>
