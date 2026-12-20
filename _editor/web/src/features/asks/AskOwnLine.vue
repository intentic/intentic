<!-- An ask the app answers with a press or two on its own line: an automation's wake held for a yes, a person asking for access, an extension waiting to be let in. -->
<script setup lang="ts">
import { Button, Notice, timeAgo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAccessRequests } from "../../client/sandbox/access/accessRequest";
import { here, page } from "../../lib/routes/links";
import { useAgents } from "../../models/fleet/useAgents";
import { accessReviewPath } from "../../models/sandbox/sandboxNav";
import { navigation } from "../../workbench/navigation/navigation";
import { useOperation } from "../../workbench/operations/operations";
import ChatDockRow from "../chat/panel/dock/ChatDockRow.vue";
import type { AskItem } from "./asksList";

const t = useT();

const props = defineProps<{ item: Extract<AskItem, { source: `wake` | `access` | `install` }>; now: number }>();

const age = computed(() => (props.item.since === undefined ? undefined : timeAgo(props.item.since, { now: props.now, days: true })));

// Each press is the ask's, in the operations ledger, so one in flight holds its line's presses wherever it is drawn again.
const pressing = useOperation(() => `asks/${props.item.key}`);
const busy = pressing.busy;

// A held wake: Start runs the automation now, Drop never; the board's own release, so its card leaves with the line.
const { releaseHeld } = useAgents();
const release = (verb: `approve` | `reject`): void => {
    const { item } = props;
    if (item.source !== `wake`) {
        return;
    }
    void pressing.run({
        what: `${item.title}`,
        tag: verb,
        failed: t(`asks.wake.couldNot`),
        quiet: true,
        task: () => releaseHeld(item.wake.id, verb),
    });
};

// A person's ask is answered by what they are granted, on their own panel; dismissing it answers it with nothing.
const { dismiss } = useAccessRequests(false);
const dismissRequest = (): void => {
    const { item } = props;
    if (item.source === `access`) {
        void pressing.run({
            what: item.title,
            tag: `dismiss`,
            failed: t(`asks.access.couldNot`),
            quiet: true,
            task: () => dismiss(item.request.email),
        });
    }
};

// Where the yes is given in full: the person's panel, or the extension's powers read whole on the Extensions tab.
const reviewAt = computed(() => {
    const { item } = props;
    if (item.source === `access`) {
        return accessReviewPath(item.request.email, item.request.want);
    }
    return item.source === `install` ? here(page.sandboxSettings(`extensions`, { query: { ext: item.extension.id } })) : undefined;
});
const review = (): void => {
    if (reviewAt.value !== undefined) {
        void navigation().push(reviewAt.value);
    }
};
</script>

<template>
    <ChatDockRow :icon="item.icon" tone="ask" :kind="item.kind" :title="item.title" :data-ask-line="item.key">
        <template v-if="age" #meta>{{ age }}</template>
        <template v-if="item.context" #detail
            ><span class="block truncate">{{ item.context }}</span></template
        >
        <template #actions>
            <template v-if="item.source === `wake`">
                <Button size="small" thumb tier="quiet" :disabled="busy" @click="release(`reject`)">{{ t(`asks.wake.drop`) }}</Button>
                <Button size="small" thumb tier="accent" :disabled="busy" @click="release(`approve`)"
                    ><Icon name="play" />{{ t(`asks.wake.start`) }}</Button
                >
            </template>
            <template v-else>
                <Button v-if="item.source === `access`" size="small" thumb tier="quiet" :disabled="busy" @click="dismissRequest">{{
                    t(`ui.action.dismiss`)
                }}</Button>
                <Button size="small" thumb tier="accent" @click="review">{{ t(`asks.review`) }}</Button>
            </template>
        </template>
        <Notice v-if="pressing.failure.value" :of="pressing.failure.value" size="sm" />
    </ChatDockRow>
</template>
