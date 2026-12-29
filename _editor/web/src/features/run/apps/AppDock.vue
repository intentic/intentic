<!-- The programs installed in one place, as icons with their names lying on the page itself: the glass over them is the
     reader's own apps' (own/OwnApps.vue). A dot under one that runs, a greyed icon in a ring while it installs, a question
     mark while its installer asks something, a mark on one whose last open or install failed. Pressing one opens it (an
     install on its way opens its page instead); resting on one, or reaching it by keyboard, raises its peek: how it runs
     here, where it opens and the other place it could, what it is doing now, and Open, Quit and Details. On a phone, which
     rests on nothing, holding one opens the same in a sheet. -->
<script setup lang="ts">
import type { AppPlaceInfo, AppsState } from "@intentic/sandbox-contract/schemas/native-apps";
import { type ActionItem, ActionSheet, AnchoredOverlay, Button, Icon, Section, ui, useDevice, useHoverIntent } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref, shallowRef, watch } from "vue";
import { SANDBOX } from "../runRows";
import AppFacts from "./AppFacts.vue";
import AppIcon from "./AppIcon.vue";
import AppMark from "./AppMark.vue";
import { APPS_ROUTE } from "./appsRoute";
import AppQuit from "./AppQuit.vue";
import { blockWords, installedHow, jobWords, opensWords, placeGlyph } from "./appWords";
import { ICON_GRID, ICON_SIZE } from "./iconGrid";
import { type DockItem, jobLive, jobShare } from "./nativeApps";
import { APP_PRESSES, pressKey } from "./useNativeApps";

const t = useT();

const { items, lane, place, state } = defineProps<{
    items: readonly DockItem[];
    /** The place: SANDBOX or the computer's id. */
    lane: string;
    /** The same as GET /apps names it; undefined while that read has not said. */
    place: AppPlaceInfo | undefined;
    state: AppsState;
}>();

const presses = inject(APP_PRESSES)!;
const apps = inject(APPS_ROUTE)!;

// On its way in or out: the icon greys and a ring goes round it, by bytes while it downloads and turning otherwise. An
// installer asking a question stops it: the ring gives way to the question's mark until someone answers.
const pendingOf = (item: DockItem): boolean => item.job !== undefined && jobLive(item.job);
const askingOf = (item: DockItem): boolean => item.job?.phase === `waiting`;
const ringOf = (item: DockItem): number | undefined => {
    const share = item.job === undefined ? undefined : jobShare(item.job);
    return share === undefined ? undefined : share * 100;
};
const cornerOf = (item: DockItem) => {
    if (item.problem !== undefined) {
        return { icon: `exclamation-circle`, tone: `danger` } as const;
    }
    return askingOf(item) ? ({ icon: `question-circle`, tone: `warning` } as const) : undefined;
};
const heading = computed(() => (lane === SANDBOX ? t(`run.apps.installedInSandbox`) : t(`run.apps.installedOn`, { place: lane })));
// A computer that takes no press now keeps its icons, and they open nothing.
const openable = (item: DockItem): boolean => item.app !== undefined && !pendingOf(item) && place?.block === undefined;

const quittable = (item: DockItem): boolean => openable(item) && item.app?.running === true && item.app.stoppable === true;

const press = (item: DockItem): void => {
    hover.hide();
    if (openable(item) && item.app !== undefined) {
        presses.open(item.app);
        return;
    }
    details(item);
};
const details = (item: DockItem): void => {
    hover.hide();
    if (item.listing !== undefined) {
        apps.openApp(item.listing, place?.place);
    }
};

/* ---- The peek: one card per dock, hanging off whichever icon raised it ---------------------------------------- */

const { mobile } = useDevice();
const hover = useHoverIntent({ open: 300, close: 150, warm: 500 });
const anchor = shallowRef<HTMLElement>();
const peeked = shallowRef<DockItem>();
// The icon is taken when the pointer arrives, not when the card opens: by then the event no longer names it.
const raiseAfter = (event: Event, item: DockItem, now: boolean): void => {
    const el = event.currentTarget;
    if (mobile.value || !(el instanceof HTMLElement)) {
        return;
    }
    const raise = (): void => {
        anchor.value = el;
        peeked.value = item;
    };
    if (now) {
        hover.show(raise);
    } else {
        hover.enter(raise);
    }
};
const open = computed({
    get: () => hover.shown.value && anchor.value !== undefined,
    set: (shown: boolean) => (shown ? hover.show() : hover.hide()),
});
// The peek follows the read: a download's bytes move under it.
const current = computed(() => (peeked.value === undefined ? undefined : (items.find((item) => item.key === peeked.value?.key) ?? peeked.value)));

const facts = computed(() => {
    const item = current.value;
    if (item === undefined) {
        return [];
    }
    const now = (): string => {
        if (item.job !== undefined && (jobLive(item.job) || item.job.phase === `failed`)) {
            return jobWords(item.job);
        }
        if (item.problem !== undefined) {
            return item.problem;
        }
        if (item.app !== undefined && presses.stillOpen(item.app)) {
            return t(`run.apps.stillOpen`);
        }
        return item.running ? t(`run.view.running`) : t(`run.apps.notRunning`);
    };
    return [
        ...(item.app === undefined ? [] : [{ label: t(`run.apps.build`), value: installedHow(state, item.app), danger: false }]),
        ...(item.app === undefined ? [] : [{ label: t(`run.apps.opens`), value: opensWords(presses.opens(item.app), place), danger: false }]),
        { label: t(`run.apps.now`), value: now(), danger: item.problem !== undefined },
    ];
});

// The other place this app could open, where the sandbox may draw on the screen of the computer it runs on: a Browsers
// tab (which an agent can use too), or that computer's screen for a reader this browser did not find there.
const elsewhere = computed(() => {
    const app = current.value?.app;
    if (app === undefined || app.opens !== `screen`) {
        return undefined;
    }
    return presses.opens(app) === `screen`
        ? ({ app, where: `desktop`, label: t(`run.apps.openInTab`) } as const)
        : ({ app, where: `screen`, label: t(`run.apps.openOnItsScreen`) } as const);
});
const openElsewhere = (): void => {
    if (elsewhere.value !== undefined) {
        presses.open(elsewhere.value.app, elsewhere.value.where);
        hover.hide();
    }
};

/* ---- The same held on a phone ---------------------------------------------------------------------------------- */

const sheet = ref(false);
const hold = (item: DockItem): void => {
    peeked.value = item;
    sheet.value = true;
};
const sheetActions = computed((): ActionItem[] => {
    const item = current.value;
    if (item === undefined) {
        return [];
    }
    const { app, listing } = item;
    const can = openable(item);
    // One asked to quit that is still there is ended outright (AppQuit.vue).
    const force = app !== undefined && presses.stillOpen(app);
    return [
        ...(can && app !== undefined ? [{ id: `open`, label: t(`ui.action.open`), icon: `external-link`, run: () => press(item) } satisfies ActionItem] : []),
        ...(can && elsewhere.value !== undefined
            ? [{ id: `elsewhere`, label: elsewhere.value.label, icon: elsewhere.value.where === `desktop` ? `globe` : `screen`, run: openElsewhere } satisfies ActionItem]
            : []),
        ...(listing === undefined ? [] : [{ id: `details`, label: t(`run.apps.details`), icon: `info-circle`, run: () => details(item) } satisfies ActionItem]),
        ...(quittable(item) && app !== undefined
            ? [
                  {
                      id: `quit`,
                      label: force ? t(`run.apps.forceQuit`) : t(`run.apps.quit`),
                      icon: `times`,
                      danger: force,
                      note: force ? t(`run.apps.forceQuitNote`) : undefined,
                      disabled: presses.quitting(app),
                      run: () => presses.quit(app, force),
                  } satisfies ActionItem,
              ]
            : []),
    ];
});
watch(sheet, (shown) => {
    if (!shown && current.value?.app !== undefined) {
        presses.quitSeen(current.value.app);
    }
});
</script>

<template>
    <Section>
        <template #label>
            <span class="inline-flex items-center gap-2"><Icon :name="placeGlyph(lane, state)" class="text-muted" />{{ heading }}</span>
        </template>
        <template v-if="place?.block !== undefined" #info><span class="text-2xs text-subtle">{{ blockWords(place.block) }}</span></template>
        <div class="px-2.5" :class="ICON_GRID">
            <AppIcon
                v-for="item in items"
                :key="item.key"
                v-longpress="mobile ? () => hold(item) : undefined"
                :name="item.name"
                :point="item.running ? `success` : undefined"
                :ring="pendingOf(item) && !askingOf(item) ? (ringOf(item) ?? `turning`) : undefined"
                :corner="cornerOf(item)"
                :quiet="pendingOf(item)"
                :aria-label="item.name"
                :data-app-dock-item="item.key"
                @click="press(item)"
                @pointerenter="raiseAfter($event, item, false)"
                @pointerleave="hover.leave()"
                @focus="raiseAfter($event, item, true)"
                @blur="hover.hide()"
            >
                <AppMark :mark="item.mark" :name="item.name" :size="ICON_SIZE" :idle="pendingOf(item) || (item.app === undefined && item.problem !== undefined)" />
            </AppIcon>
        </div>

        <AnchoredOverlay v-model="open" :anchor="anchor" side="bottom" cross="start" :gap="4" :restore-focus="false">
            <div v-if="current !== undefined" class="flex w-60 flex-col gap-2.5 p-3" @pointerenter="hover.cancel()" @pointerleave="hover.leave()">
                <p class="text-sm font-medium text-content">{{ current.name }}</p>
                <AppFacts :facts="facts" />
                <button v-if="elsewhere !== undefined && openable(current)" type="button" :class="ui.textButton({ tone: `quiet` })" @click="openElsewhere">
                    {{ elsewhere.label }}
                </button>
                <div v-if="openable(current) || current.listing !== undefined" class="flex flex-wrap gap-1.5">
                    <Button
                        v-if="openable(current) && current.app !== undefined"
                        tier="boring"
                        size="small"
                        :label="t(`ui.action.open`)"
                        :loading="presses.pending(pressKey.open(current.app))"
                        @click="press(current)"
                    />
                    <AppQuit v-if="quittable(current) && current.app !== undefined" :key="current.key" :app="current.app" />
                    <Button v-if="current.listing !== undefined" tier="quiet" size="small" :label="t(`run.apps.details`)" @click="details(current)" />
                </div>
            </div>
        </AnchoredOverlay>
        <ActionSheet v-if="mobile" v-model="sheet" :actions="sheetActions" :header="current?.name">
            <AppFacts :facts="facts" class="px-3 pb-2" />
        </ActionSheet>
    </Section>
</template>
