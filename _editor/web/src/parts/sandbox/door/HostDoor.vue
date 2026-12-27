<!-- WHAT STANDS BESIDE A FIX THAT RUNS ON ANOTHER COMPUTER, or in place of its button where this page cannot get there: the
     computer as a chip, whose card draws the way to it and where it breaks, then the way on. -->
<script setup lang="ts">
import { Button, Code, commandLang, CopyButton, Icon, type IconName, InfoHint, type Tip, toneInk, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watchEffect } from "vue";
import { RouterLink } from "vue-router";
import { ARROW, BOX, BOX_GOOD, FIGURE, LANE } from "../../../components/explainerAtoms";
import HintCard from "../../../components/hint/HintCard.vue";
import { capabilityRoute } from "../../../models/sandbox/devices/deviceLinks";
import { useDevices } from "../../../models/sandbox/devices/useDevices";
import DoorFigure, { type DoorStop } from "./DoorFigure.vue";
import { type DoorStanding, doorStanding } from "./doorStanding";

// (2026-12-27) It was two paragraphs, one per fix, each ending in the computer's error in full. What a reader needs in sight
// is which computer and that it is out of reach; the rest is the card's. Read again while it shows, so the button comes
// back by itself once the computer answers.

const {
    slug,
    hostId,
    command,
    action,
    pressing = false,
    unrecorded = false,
} = defineProps<{
    slug: string | undefined;
    /** The door the fix's own button goes through; the chip then shows only while that computer is struggling. */
    hostId?: string | undefined;
    /** What to run there by hand, offered to copy; absent where the caller prints it. */
    command?: string | undefined;
    /** What the fix's button says, which the card's way back ends in. */
    action: string;
    /** The fix is the step being asked for, so its copy is lit. */
    pressing?: boolean;
    /** The sandbox does not know the checkout its image came from, so no computer could be told where to run this. */
    unrecorded?: boolean;
}>();

const t = useT();
// Asked again only while there is a break to see mended.
const showing = ref(false);
const { devices } = useDevices({ poll: showing });

type Standing = DoorStanding | { readonly kind: `unrecorded` };
const standing = computed((): Standing | undefined => (unrecorded ? { kind: `unrecorded` } : doorStanding(devices.value, slug, hostId)));
watchEffect(() => (showing.value = standing.value !== undefined));
const name = computed(() => (standing.value !== undefined && `name` in standing.value ? standing.value.name : undefined));
const said = computed(() => (standing.value !== undefined && `said` in standing.value ? standing.value.said : undefined));

interface Drawn {
    readonly title: string;
    /** The join that is broken, by the stop it leads to: 1 the computer, 2 what is on it. */
    readonly broken: number;
    readonly last: DoorStop;
    /** What brings the button back, as the box before it; none where the button is here already. */
    readonly back?: { readonly icon: IconName; readonly text: string; readonly mono?: boolean };
}
const SANDBOXES = computed((): DoorStop => ({ icon: `box`, label: t(`sandbox.hostDoor.sandboxes`), dim: true }));
const draw = (at: Standing | undefined): Drawn | undefined => {
    switch (at?.kind) {
        case undefined:
            return undefined;
        case `strained`:
            return { title: t(`sandbox.hostDoor.notListing`, { name: at.name }), broken: 2, last: SANDBOXES.value };
        case `unlisted`:
            return {
                title: t(`sandbox.hostDoor.notListing`, { name: at.name }),
                broken: 2,
                last: SANDBOXES.value,
                back: { icon: `refresh`, text: t(`sandbox.hostDoor.answers`, { name: at.name }) },
            };
        case `offline`:
            return {
                title: t(`sandbox.hostDoor.offline`, { name: at.name }),
                broken: 1,
                last: SANDBOXES.value,
                back: { icon: `refresh`, text: t(`sandbox.hostDoor.returns`, { name: at.name }) },
            };
        case `unconnected`:
            return {
                title: t(`sandbox.hostDoor.unconnected`, { name: at.name }),
                broken: 1,
                last: SANDBOXES.value,
                back: { icon: `plug`, text: t(`sandbox.hostDoor.connect`, { name: at.name }) },
            };
        case `nobody`:
            return {
                title: t(`sandbox.hostDoor.nobody`),
                broken: 1,
                last: SANDBOXES.value,
                back: { icon: `plug`, text: t(`sandbox.hostDoor.connectComputer`) },
            };
        case `unrecorded`:
            return {
                title: t(`sandbox.hostDoor.unrecorded`),
                broken: 2,
                last: { icon: `folder`, label: t(`sandbox.hostDoor.checkout`), dim: true },
                back: { icon: `terminal`, text: `dev-sandbox.sh`, mono: true },
            };
    }
};
const drawn = computed(() => draw(standing.value));
const stops = computed((): DoorStop[] =>
    drawn.value === undefined
        ? []
        : [
              { icon: `globe`, label: t(`sandbox.hostDoor.page`) },
              { icon: `desktop`, label: name.value ?? t(`sandbox.hostDoor.computer`), dim: drawn.value.broken === 1 },
              drawn.value.last,
          ],
);

const chip = computed(() => name.value ?? (standing.value?.kind === `unrecorded` ? t(`sandbox.hostDoor.checkout`) : t(`sandbox.hostDoor.noComputer`)));
const copyTip = computed((): Tip => ({ title: name.value === undefined ? t(`sandbox.hostDoor.runThere`) : t(`sandbox.hostDoor.runOn`, { name: name.value }), quote: command }));
</script>

<template>
    <!-- A caller with its own command on screen has nothing to add where no computer can be named. -->
    <div v-if="drawn && standing && (command !== undefined || standing.kind !== `nobody`)" class="flex flex-wrap items-center gap-2" :data-door="standing.kind">
        <!-- The label heads the card's sheet on a phone, over the title. -->
        <InfoHint :label="chip" wide>
            <template #trigger>
                <span :class="ui.chip({ size: `sm` })">
                    <Icon name="desktop" class="text-subtle" aria-hidden="true" />
                    {{ chip }}
                    <Icon :name="standing.kind === `strained` ? `exclamation-circle` : `link-broken`" :class="toneInk(`warning`)" aria-hidden="true" />
                </span>
            </template>
            <HintCard :title="drawn.title">
                <figure :class="FIGURE">
                    <DoorFigure class="self-center" :stops="stops" :broken="drawn.broken" />
                    <!-- The computer's own words, whole: which of its programs gave up is the fact. -->
                    <p v-if="said" class="m-0 line-clamp-4 break-words border-t border-line-subtle pt-2 font-mono text-2xs text-muted">{{ said }}</p>
                </figure>
                <div v-if="drawn.back" class="flex flex-wrap items-center gap-1.5">
                    <span :class="BOX"><Icon :name="drawn.back.icon" class="text-subtle" /><span :class="{ 'font-mono': drawn.back.mono }">{{ drawn.back.text }}</span></span>
                    <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                    <span :class="BOX_GOOD"><Icon name="pointer" />{{ action }}</span>
                </div>
                <div v-if="command !== undefined" class="flex flex-col gap-1.5">
                    <span :class="LANE">{{ copyTip.title }}</span>
                    <Code :code="command" :lang="commandLang(`unix`)" :wrap="true" />
                </div>
            </HintCard>
        </InfoHint>
        <Button
            v-if="standing.kind === `unconnected`"
            :as="RouterLink"
            :to="capabilityRoute(standing.card, { device: standing.name })"
            :tier="pressing ? `accent` : `boring`"
            size="small"
            :label="t(`sandbox.hostDoor.connect`, { name: standing.name })"
        >
            <template #icon><Icon name="plug" /></template>
        </Button>
        <!-- A glyph alone beside Connect, which is the step being asked for there. -->
        <CopyButton
            v-if="command !== undefined"
            v-tooltip.top="copyTip"
            :text="command"
            :label="standing.kind === `unconnected` ? undefined : t(`sandbox.hostDoor.copyCommand`)"
            :cta="pressing"
        />
    </div>
</template>
