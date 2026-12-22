<!-- A lane's dock: the programs installed in its place, as icons with their names, first on the lane's card. A dot under
     one that runs, a greyed icon in a ring while it installs, a question mark while its installer asks something, a mark
     on one whose last open or install failed. Pressing one
     opens it (an install on its way opens its page instead); resting on one, or reaching it by keyboard, raises its peek:
     how it runs here, where it opens and the other place it could, what it is doing now, and Open, Quit and Details. -->
<script setup lang="ts">
import type { AppPlaceInfo, AppsState } from "@intentic/sandbox-contract/schemas/native-apps";
import { AnchoredOverlay, Button, Icon, ProgressRing, ui, useHoverIntent } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, shallowRef } from "vue";
import AppMark from "./AppMark.vue";
import { APPS_ROUTE } from "./appsRoute";
import AppQuit from "./AppQuit.vue";
import { installedHow, jobWords, opensWords } from "./appWords";
import { type DockItem, jobLive, jobShare } from "./nativeApps";
import { APP_PRESSES, pressKey } from "./useNativeApps";

const t = useT();

const { items, place, state } = defineProps<{
    items: readonly DockItem[];
    /** The lane's place as GET /apps names it; undefined while that read has not said. */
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

const hover = useHoverIntent({ open: 300, close: 150, warm: 500 });
const anchor = shallowRef<HTMLElement>();
const peeked = shallowRef<DockItem>();
// The icon is taken when the pointer arrives, not when the card opens: by then the event no longer names it.
const raiseAfter = (event: Event, item: DockItem, now: boolean): void => {
    const el = event.currentTarget;
    if (!(el instanceof HTMLElement)) {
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
</script>

<template>
    <div class="flex flex-wrap gap-1 px-2.5 py-2.5">
        <button
            v-for="item in items"
            :key="item.key"
            type="button"
            class="group relative flex w-18 flex-col items-center gap-1.5 rounded-lg pt-1.5 pb-1 transition-colors hover:bg-overlay focus-visible:bg-overlay focus:outline-none"
            :aria-label="item.name"
            :data-app-dock-item="item.key"
            @click="press(item)"
            @pointerenter="raiseAfter($event, item, false)"
            @pointerleave="hover.leave()"
            @focus="raiseAfter($event, item, true)"
            @blur="hover.hide()"
        >
            <span class="relative flex size-12 items-center justify-center">
                <AppMark :mark="item.mark" :name="item.name" :size="40" :idle="pendingOf(item) || (item.app === undefined && item.problem !== undefined)" />
                <ProgressRing
                    v-if="pendingOf(item) && !askingOf(item)"
                    :value="ringOf(item) ?? 25"
                    :size="48"
                    :stroke="2"
                    class="absolute inset-0 text-primary-600"
                    :class="ringOf(item) === undefined ? `animate-spin` : ``"
                />
                <Icon v-if="item.problem !== undefined" name="exclamation-circle" class="absolute -top-0.5 -right-0.5 rounded-full bg-card text-xs text-danger" />
                <Icon v-else-if="askingOf(item)" name="question-circle" class="absolute -top-0.5 -right-0.5 rounded-full bg-card text-xs text-warning" />
                <span v-if="item.running" class="absolute -bottom-1 left-1/2 size-1 -translate-x-1/2 rounded-full bg-content/60" aria-hidden="true" />
            </span>
            <span class="max-w-full truncate px-1 text-2xs" :class="pendingOf(item) ? `text-muted` : `text-content`">{{ item.name }}</span>
        </button>

        <AnchoredOverlay v-model="open" :anchor="anchor" side="bottom" cross="start" :gap="4" :restore-focus="false">
            <div v-if="current !== undefined" class="flex w-60 flex-col gap-2.5 p-3" @pointerenter="hover.cancel()" @pointerleave="hover.leave()">
                <p class="text-sm font-medium text-content">{{ current.name }}</p>
                <dl class="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
                    <template v-for="fact in facts" :key="fact.label">
                        <dt class="text-muted">{{ fact.label }}</dt>
                        <dd class="break-words" :class="fact.danger ? `text-danger` : `text-content`">{{ fact.value }}</dd>
                    </template>
                </dl>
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
    </div>
</template>
