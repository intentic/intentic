<!-- What a guarded secret answers anywhere off its "Goes to" list, for this secret alone or as every secret does: the
     guardrails' `secrets.newHost`, item by the secret's name (a connection's credential by the connection's id). Drawn
     under "Goes to" while its guard is on; with the guard off nothing is weighed, so there is nothing to answer. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import GuardrailItemPicker from "../../../../parts/sandbox/GuardrailItemPicker.vue";
import SecretFact from "./SecretFact.vue";

const t = useT();

defineProps<{
    /** Which secret, as the guardrails name it: its own name, or a connection's id for that connection's credential. */
    item: string;
    /** The secret's name as its row shows it. */
    name: string;
}>();
</script>

<template>
    <SecretFact :label="t(`capabilities.secretHosts.elsewhere`)">
        <GuardrailItemPicker
            use-case="secrets.newHost"
            :item="item"
            :from="t(`capabilities.secretHosts.allSecrets`)"
            :label="t(`capabilities.secretHosts.elsewhereFor`, { name })"
            variant="ghost"
        />
    </SecretFact>
</template>
