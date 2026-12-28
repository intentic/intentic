<!-- "I'M LEAVING", FROM THE AGENTS BOARD (AgentsView.vue), in its header beside New agent: the last place someone looks
     before they go. Agents carry on by themselves once nobody has been at the editor for a while (Sandbox ▸ Agent ▸
     Finishing); this is the press that skips the wait, and it ends by itself once somebody is back.

     Quiet at rest: a bare moon, no box and no word, so a board with plenty on it gains one glyph. Pressed, it fills and
     says so until its reader is gone. On the browser's bar (`carried`, workbench/bar/barControls.ts) it is said there and
     its panel hangs from under it. Its panel shows who answers what then, before anyone presses it, since it decides things
     in the owner's name (AwayFigure), and holds the switch and the wait, changed where they are read. -->
<script setup lang="ts">
import { leaving, returned, type ServedWhenAway, type WhenAway } from "@intentic/sandbox-contract/schemas/when-away";
import { Button, Notice, ResponsiveOverlay, type Tip, ToggleSwitch } from "@intentic/ui";
import { formatClock } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { here, page } from "../../../lib/routes/links";
import { useWhenAway } from "../../../models/sandbox/guardrails/awayQuestions";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import AwayMinutes from "../../../parts/sandbox/AwayMinutes.vue";
import type { BrowserBarUnder } from "../../../app/environments/presence/intenticBrowser";
import BarAnchor from "../../../workbench/bar/BarAnchor.vue";
import { useBarControls } from "../../../workbench/bar/barControls";
import { settingHash } from "../../../workbench/hub/hubSearch";
import AwayFigure from "./AwayFigure.vue";
import { awayTip } from "./boardAway";

const { carried = false } = defineProps<{ carried?: boolean }>();

const t = useT();
const router = useRouter();
const { patch, refusal } = useSandboxSettings();
const { away, questions } = useWhenAway();
const access = useAccess();
// Settings are written by Full access; until the reader's access is known the moon stands and the daemon decides.
const mayChange = computed(() => !access.known.value || access.can(`settings.set`));

const anchor = ref<HTMLElement>();
const open = ref(false);

const under = ref<BrowserBarUnder>();

const since = computed(() => away.value?.leftAt);
const left = computed(() => since.value !== undefined);
const heading = computed(() => (left.value ? t(`agents.boardAway.left`) : t(`agents.boardAway.leave`)));
// While the panel is open it says all of it, so no card covers it.
const tip = computed((): Tip | undefined => (open.value || away.value === undefined ? undefined : awayTip(away.value)));

useBarControls(() =>
    carried && away.value !== undefined && mayChange.value
        ? [
              {
                  id: `away`,
                  icon: left.value ? `moon-fill` : `moon`,
                  label: left.value ? t(`agents.boardAway.lit`) : heading.value,
                  title: heading.value,
                  // At rest a bare moon, as in the header: only once pressed does it say so.
                  named: left.value,
                  on: left.value || open.value,
                  press: (at) => {
                      under.value = at;
                      open.value = !open.value;
                  },
              },
          ]
        : [],
);

const write = (whenAway: ServedWhenAway): void => patch({ whenAway });
// The fields travel as one object, so every change writes the whole of it back with only its own moved.
const change = (fields: Partial<WhenAway>): void => {
    if (away.value !== undefined) {
        write({ ...away.value, ...fields });
    }
};
const press = (): void => {
    if (away.value !== undefined) {
        write(left.value ? returned(away.value) : leaving(away.value, Date.now()));
        open.value = false;
    }
};
const toSettings = (): void => {
    open.value = false;
    void router.push(here(page.sandboxSettings(`agent`, { query: { section: `finishing` }, hash: settingHash(`agent-when-away`) })));
};
</script>

<template>
    <template v-if="away !== undefined && mayChange">
        <!-- Sized and washed as the metrics beside it (BoardMetrics.vue), so the header's quiet controls read as one set. -->
        <BarAnchor v-if="carried" v-model:element="anchor" :under="under" />
        <button
            v-else
            ref="anchor"
            type="button"
            data-board-away
            :data-left="left"
            :aria-expanded="open"
            aria-haspopup="dialog"
            :aria-label="heading"
            class="touch-target flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 transition-colors"
            :class="open ? `bg-content/8 text-content` : `text-muted hover:bg-content/5 hover:text-content`"
            v-tooltip.bottom="tip"
            @click="open = !open"
        >
            <Icon :name="left ? `moon-fill` : `moon`" class="text-xs" :class="left ? `text-accent` : ``" />
            <span v-if="left" class="text-2xs">{{ t(`agents.boardAway.lit`) }}</span>
        </button>
        <ResponsiveOverlay v-model="open" :anchor="anchor" side="bottom" cross="end" panel-class="w-72 max-w-[calc(100vw-2rem)]">
            <section data-panel="away" class="flex flex-col gap-3 p-3 text-xs" :aria-label="heading">
                <header class="flex flex-col gap-0.5">
                    <h3 class="font-medium text-content">{{ t(`agents.boardAway.keepGoing`) }}</h3>
                    <p v-if="since !== undefined" class="text-subtle">{{ t(`agents.boardAway.whenLeft`, { since: formatClock(since) }) }}</p>
                </header>
                <AwayFigure :questions="questions" />
                <RouterLink
                    :to="here(page.sandboxSettings(`guardrails`))"
                    class="self-center text-2xs text-link hover:underline"
                    @click="open = false"
                >
                    {{ t(`sandbox.agentProceed.changeInGuardrails`) }}
                </RouterLink>
                <div class="flex flex-col gap-2 border-t border-line pt-3">
                    <label class="flex cursor-pointer items-center justify-between gap-2">
                        <span class="font-medium text-content">{{ t(`agents.boardAway.carryOn`) }}</span>
                        <ToggleSwitch
                            class="ui-switch-sm"
                            :model-value="away.carryOn"
                            @update:model-value="(carryOn: boolean) => change({ carryOn })"
                        />
                    </label>
                    <div v-if="away.carryOn" class="flex items-center justify-between gap-2">
                        <span class="text-muted">{{ t(`agents.boardAway.nobodyFor`) }}</span>
                        <AwayMinutes :minutes="away.afterMinutes" @change="(afterMinutes: number) => change({ afterMinutes })" />
                    </div>
                </div>
                <Notice v-if="refusal !== undefined" :of="refusal" />
                <div class="flex items-center justify-between gap-2">
                    <Button size="small" tier="quiet" @click="toSettings">{{ t(`agents.boardAway.allSettings`) }}</Button>
                    <Button v-if="left" size="small" tier="boring" @click="press">{{ t(`agents.boardAway.stay`) }}</Button>
                    <Button v-else size="small" tier="accent" @click="press"><Icon name="moon" />{{ t(`agents.boardAway.leave`) }}</Button>
                </div>
            </section>
        </ResponsiveOverlay>
    </template>
</template>
