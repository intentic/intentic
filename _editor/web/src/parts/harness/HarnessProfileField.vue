<!-- The "Runs as" field of an endpoint or local model card's form, answered as a choice rather than typed: a local
     model's `profile` holds the profile itself, an endpoint's `harness` the JSON text of its own and its models' (contract
     EndpointHarnessTextSchema), which only this component reads and writes. A connected endpoint lists its models under
     the choice, each with one of its own. The form saves both with the rest of its answers. -->
<script setup lang="ts">
import { type HarnessProfile, HarnessProfileSchema } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { computed } from "vue";
import { endpointHarnessOf, type HarnessPlace, withEndpointProfile } from "../../models/harness/harnessProfile";
import EndpointModelProfiles from "./EndpointModelProfiles.vue";
import HarnessProfileChoice from "./HarnessProfileChoice.vue";

const { kind, fieldKey, values, connection } = defineProps<{
    kind: `endpoint` | `localmodel`;
    fieldKey: string;
    /** The form's live answers: this reads and writes its own key, reactivity is the caller's object. */
    values: Record<string, string>;
    /** The connection the form is over; undefined while it adds one, which has no models to list yet. */
    connection?: string | undefined;
}>();

const place = computed<HarnessPlace>(() => (kind === `endpoint` ? { kind, baseUrl: values[`baseUrl`] } : { kind }));

const profile = computed<HarnessProfile | undefined>({
    get: () => (kind === `endpoint` ? endpointHarnessOf(values[fieldKey]).profile : HarnessProfileSchema.safeParse(values[fieldKey]).data),
    set: (next) => {
        values[fieldKey] = kind === `endpoint` ? withEndpointProfile(values[fieldKey], next) : (next ?? ``);
    },
});
const text = computed({
    get: () => values[fieldKey] ?? ``,
    set: (next: string) => {
        values[fieldKey] = next;
    },
});
</script>

<template>
    <HarnessProfileChoice v-model="profile" :place="place">
        <EndpointModelProfiles v-if="kind === `endpoint` && connection !== undefined" v-model="text" :endpoint="connection" />
    </HarnessProfileChoice>
</template>
