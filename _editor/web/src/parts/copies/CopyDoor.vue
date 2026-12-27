<!-- The way to the copy page from Environment, under what the sandbox has: whose things there are to bring, and while a copy
     goes or has left something to do, how that stands. A file or another assistant's setup is a line of its own, on Advanced. -->
<script setup lang="ts">
import { basePx, Icon, Meter, Row, RowGroup, SandboxLogo, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useTier } from "../../client/sandbox/useTier";
import { here, page } from "../../lib/routes/links";
import { copyPage, copySources } from "../../models/copies/copyFrom";
import { jobPercent, jobView } from "../../models/copies/copyJob";
import { endedLine, jobTitle, someNames, travelledLine } from "../../models/copies/copyJobWords";
import { useStandingCopy } from "../../models/copies/useStandingCopy";
import { settingHash } from "../../workbench/hub/hubSearch";

const { advanced } = defineProps<{ advanced: boolean }>();

const t = useT();
const { canShip } = useTier();
const { sandboxes, activeSandboxId } = useSandbox();
const { job, going } = useStandingCopy(canShip);

const others = computed(() => copySources(sandboxes.value ?? [], activeSandboxId.value));
// With no other sandbox of theirs there is nothing behind it, until a copy from one that has gone since is put away.
const offered = computed(() => job.value !== undefined || others.value.length > 0);

// The one sandbox the row is about: a copy's, or the only one there is to copy from.
const from = computed(() => {
    const copied = job.value?.from.sandboxId;
    return copied === undefined ? (others.value.length === 1 ? others.value[0] : undefined) : sandboxes.value?.find((row) => row.id === copied);
});
const title = computed(() => (job.value === undefined ? t(`sandbox.copy.title`) : jobTitle(job.value)));
const line = computed(() => {
    const standing = job.value;
    if (standing === undefined) {
        return t(`sandbox.copy.door`, { names: someNames(others.value.map(({ name }) => ({ label: name }))) });
    }
    if (going.value === undefined) {
        return endedLine(standing);
    }
    if (standing.phase === `paused`) {
        return t(`sandbox.copy.paused`, { name: standing.from.name });
    }
    const { settled, total } = jobView(standing);
    return [t(`sandbox.copy.ofThings`, { settled, count: total }, total), travelledLine(standing)].filter((part) => part !== undefined).join(` · `);
});
// What the copy page has a press for: a thing that failed, or came with one step of the person's own.
const left = computed(() => {
    if (job.value === undefined || going.value !== undefined) {
        return 0;
    }
    const view = jobView(job.value);
    return view.failed.length + view.left.length;
});
</script>

<template>
    <RowGroup v-if="canShip && (offered || advanced)">
        <RouterLink v-if="offered" :to="here(copyPage())" class="block" data-copy-door>
            <Row interactive chevron :title="title">
                <template #lead="{ mark, iconClass }">
                    <SandboxLogo v-if="from" :image="from.image" :name="from.name" :size="mark" />
                    <span v-else class="flex shrink-0 justify-center text-muted" :style="{ width: basePx(mark) }"><Icon name="copy" :class="iconClass" /></span>
                </template>
                <template #description>
                    <span class="line-clamp-2 md:line-clamp-1">
                        {{ line
                        }}<template v-if="left > 0"
                            >{{ ` · ` }}<span :class="toneInk(`warning`)">{{ t(`sandbox.copy.leftToDo`, { count: left }, left) }}</span></template
                        >
                    </span>
                </template>
                <template v-if="going" #below>
                    <Meter
                        :value="jobPercent(going) / 100"
                        :tone="going.phase === `paused` ? `muted` : `accent`"
                        :label="title"
                        :valuetext="`${jobPercent(going)}%`"
                    />
                </template>
            </Row>
        </RouterLink>
        <RouterLink v-if="advanced" :to="here(page.sandboxSettings(`copy`, { hash: settingHash(`copy-file`) }))" class="block">
            <Row interactive chevron :title="t(`sandbox.copy.doorFile`)">
                <!-- As wide as the logo over it, so the two names start on one line. -->
                <template #lead="{ mark, iconClass }">
                    <span class="flex shrink-0 justify-center text-muted" :style="{ width: basePx(mark) }"><Icon name="upload" :class="iconClass" /></span>
                </template>
            </Row>
        </RouterLink>
    </RowGroup>
</template>
