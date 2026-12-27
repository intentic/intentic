<!-- On a new sandbox nothing has run in yet: one line offering to make it like the sandbox its owner uses, put away for good
     with one press. While that copy goes, the line says how far it is; after it, nothing. -->
<script setup lang="ts">
import { SandboxLogo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { computerAgents, supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { here } from "../../lib/routes/links";
import { copyPage, copySources, usualSource } from "../../models/copies/copyFrom";
import { currentJob, jobGoing, jobPercent } from "../../models/copies/copyJob";
import { isNotOffered, stopOffering } from "../../models/copies/notOffered";
import { pinnedSandboxes } from "../../models/home/pinnedSandboxes";

const t = useT();
const { sandboxes, activeSandboxId, active } = useSandbox();

const others = computed(() => copySources(sandboxes.value, activeSandboxId.value).length > 0);
const source = computed(() => usualSource(sandboxes.value, activeSandboxId.value, pinnedSandboxes.value));
// Its owner's to fill, and one from before copying has no such page.
const possible = computed(
    () => active.value?.tier === `owner` && !computerAgents.value && others.value && supportsRoute(`copies.state`),
);
const { query } = useSandboxQuery({ ...rpcQuery(`copies.state`), enabled: possible });
const job = computed(() => currentJob(query.data.value?.jobs ?? []));
const going = computed(() => (possible.value && job.value !== undefined && jobGoing(job.value) ? job.value : undefined));
// Not before the read has answered: a line that came and went would be the first thing a new sandbox did.
const offered = computed(
    () => possible.value && query.data.value !== undefined && job.value === undefined && !isNotOffered(activeSandboxId.value ?? ``),
);
</script>

<template>
    <p v-if="going" class="flex items-center gap-x-2 text-xs text-muted tabular-nums" data-copy-offer>
        <RouterLink :to="here(copyPage())" :class="ui.textButton()">{{
            t(`sandbox.copy.offerGoing`, { name: going.from.name, percent: jobPercent(going) })
        }}</RouterLink>
    </p>
    <p v-else-if="offered" class="flex items-center gap-x-2 text-xs text-muted" data-copy-offer>
        <SandboxLogo v-if="source" :image="source.image ?? null" :name="source.name" :size="16" class="shrink-0" />
        <span class="min-w-0">
            <RouterLink :to="here(copyPage({ from: source?.id }))" :class="ui.textButton()">{{
                source ? t(`sandbox.copy.makeAlike`, { name: source.name }) : t(`sandbox.copy.title`)
            }}</RouterLink>
        </span>
        <button
            type="button"
            class="touch-target flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-2xs text-subtle hover:text-content focus-visible:outline-2 focus-visible:outline-primary-500"
            :aria-label="t(`ui.action.dismiss`)"
            v-tooltip.top="t(`ui.action.dismiss`)"
            @click="stopOffering(activeSandboxId ?? ``)"
        >
            <Icon name="times" />
        </button>
    </p>
</template>
