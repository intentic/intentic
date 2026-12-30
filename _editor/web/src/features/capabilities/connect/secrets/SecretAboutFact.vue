<!-- How a secret came to be here: who asked for it or made it, when, and what they said it was for, with the way back to them. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import type { SecretAbout } from "@intentic/sandbox-contract/schemas/secrets";
import { timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { useAgents } from "../../../../models/fleet/useAgents";
import SecretFact from "./SecretFact.vue";
import { capitalized } from "./secretFacts";
import { FIXED_VALUE, VALUE_NOTE, VALUE_TEXT } from "./secretLook";

// (2026-12-16) Kept by the sandbox when the value was stored (never the value): an agent names a secret mid-conversation,
// and weeks later its name is all a list shows. The conversation it came from, and the words it asked with, say what it is
// for; the link it gave is where a new one is made when this one has to be rotated.

const t = useT();

const { about } = defineProps<{ about: SecretAbout }>();

const { agentById } = useAgents();

const said = computed(() => {
    const when = timeAgo(about.at, { days: true });
    switch (about.how) {
        case `asked`:
            return capitalized(t(`capabilities.secretAbout.asked`, { when }));
        case `generated`:
            return capitalized(t(`capabilities.secretAbout.generated`, { when }));
        case `imported`:
            return capitalized(t(`capabilities.secretAbout.imported`, { when }));
        default:
            return capitalized(t(`capabilities.secretAbout.set`, { when }));
    }
});
// The conversation by its title while the board knows it; a gone one by nothing, since its id says nothing to a reader.
const conversation = computed(() => {
    const id = about.conversation;
    const agent = id === undefined ? undefined : agentById(id);
    return id === undefined || agent === undefined ? undefined : { to: here(page.agent(id)), title: agent.title };
});
const link = computed(() => (about.link?.startsWith(`https://`) === true ? about.link : undefined));
</script>

<template>
    <SecretFact :label="t(`capabilities.secretAbout.label`)">
        <span :class="FIXED_VALUE">
            <span :class="VALUE_TEXT">
                {{ said
                }}<template v-if="conversation">
                    · <RouterLink :to="conversation.to" :class="ui.textButton({ inline: true })">{{ conversation.title }}</RouterLink></template
                >
            </span>
            <span v-if="about.where" :class="VALUE_NOTE">{{ about.where }}</span>
            <a v-if="link" :href="link" target="_blank" rel="noopener noreferrer" :class="ui.textButton({ flush: true })">{{
                t(`capabilities.secretAbout.getNew`)
            }}</a>
        </span>
    </SecretFact>
</template>
