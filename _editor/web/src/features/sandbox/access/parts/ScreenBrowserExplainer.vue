<script setup lang="ts">
import { Icon, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, BOX_FADED, LANE } from "../../../../components/explainerAtoms";

// The (i) beside "Sandbox browser on your screen": that browser drawn as a window with one allowed site. Its tab strip
// is the rule: a tab on the site and one on its subdomain are the agent's, so is a blank tab the agent opened, and a tab
// on any other site is refused (cdp-site-rules.ts standingOf: allowed, neutral, refused). The page an agent holds wears
// the marker (page-marker.ts); a tab that leaves the site is taken back (site-filter-proxy.ts). Then the two facts the
// window can't draw: it keeps the owner's sign-ins, so nothing is the agents' until a site is added, and it asks agents'
// tools rather than walls them off. Sample sites, and the caption says so. Under the window, the browsers this list is
// not about, which the owner took it for (2026-12-23): the agents' own, and the owner's, whose sites its extension holds.

const t = useT();

// Host names, which no language translates. On a narrow card only the subdomain's tab gives up room (`gives`), so the
// site, the blank tab and the refused one stay readable.
const ALLOWED = `github.com`;

const TABS = computed(
    () =>
        [
            { key: `site`, label: ALLOWED, held: true, active: true, gives: false },
            { key: `sub`, label: `api.github.com`, held: true, active: false, gives: true },
            { key: `blank`, label: t(`sandbox.screenBrowser.explainer.blank`), held: true, active: false, gives: false },
            { key: `other`, label: `gmail.com`, held: false, active: false, gives: false },
        ] as const,
);

const OTHERS = computed(
    () =>
        [
            { icon: `robot`, whose: t(`sandbox.screenBrowser.explainer.agentsOwn`), rule: t(`sandbox.screenBrowser.explainer.anySite`) },
            { icon: `globe`, whose: t(`sandbox.screenBrowser.explainer.yourOwn`), rule: t(`sandbox.screenBrowser.explainer.inExtension`) },
        ] as const,
);

const HELD = toneInk(`success`);
// The marker band across the top of a page an agent holds.
const MARKER = toneTint(`primary`, `soft`, `flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[0.625rem] leading-none`);
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.screenBrowser.title`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.screenBrowser.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The list this page holds, which the tabs below are read against. -->
                <span class="flex min-w-0 items-center gap-1.5">
                    <span :class="LANE">{{ t(`sandbox.screenBrowser.explainer.allowed`) }}</span>
                    <span :class="BOX" class="font-mono"><Icon name="globe" class="text-subtle" />{{ ALLOWED }}</span>
                </span>

                <!-- The browser on your screen: a tab strip over the page the agent holds. -->
                <div class="flex flex-col overflow-hidden rounded-lg border border-line bg-card shadow-sm">
                    <div class="flex items-end gap-0.5 border-b border-line-subtle bg-canvas/60 px-1 pt-1">
                        <span
                            v-for="tab in TABS"
                            :key="tab.key"
                            class="flex items-center gap-1 rounded-t-md border border-b-0 px-1 py-1 text-[0.625rem] leading-none"
                            :class="[
                                tab.active ? `border-line bg-card text-content` : `border-transparent text-muted`,
                                tab.gives ? `min-w-0` : `shrink-0`,
                                tab.held ? `` : `opacity-70`,
                            ]"
                        >
                            <Icon v-if="tab.held" name="robot" :class="HELD" class="shrink-0" />
                            <Icon v-else name="lock" class="shrink-0 text-subtle" />
                            <span class="truncate" :class="tab.held ? `` : `line-through decoration-line-strong`">{{ tab.label }}</span>
                        </span>
                    </div>
                    <div class="flex flex-col gap-1.5 p-1.5">
                        <span :class="MARKER"><Icon name="robot" />{{ t(`sandbox.screenBrowser.explainer.marker`) }}</span>
                        <span class="flex flex-col gap-1 px-0.5 pb-0.5" aria-hidden="true">
                            <span class="h-1.5 w-3/4 rounded-full bg-line-strong" />
                            <span class="h-1.5 w-1/2 rounded-full bg-line" />
                        </span>
                    </div>
                </div>

                <!-- What each mark on a tab means, then what happens to a tab that wanders off. -->
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted">
                    <span class="flex items-center gap-1"
                        ><Icon name="robot" :class="HELD" />{{ t(`sandbox.screenBrowser.explainer.agentsSee`) }}</span
                    >
                    <span class="flex items-center gap-1"
                        ><Icon name="lock" class="text-subtle" />{{ t(`sandbox.screenBrowser.explainer.refused`) }}</span
                    >
                </div>
                <div class="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="BOX"><Icon name="robot" :class="HELD" />{{ ALLOWED }}</span>
                    <Icon name="arrow-right" :class="ARROW" />
                    <!-- Any other host, which no language translates. -->
                    <span :class="BOX_FADED">example.com</span>
                    <span class="flex items-center gap-1 text-2xs text-muted"
                        ><Icon name="undo" class="text-subtle" />{{ t(`sandbox.screenBrowser.explainer.takenBack`) }}</span
                    >
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.screenBrowser.explainer.sample`) }}</figcaption>
            </figure>

            <!-- The browsers this list says nothing about, each with what does. -->
            <div class="flex min-w-0 flex-col items-start gap-1.5">
                <span :class="LANE">{{ t(`sandbox.screenBrowser.explainer.elsewhere`) }}</span>
                <span v-for="other in OTHERS" :key="other.icon" class="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span :class="BOX"><Icon :name="other.icon" class="text-subtle" />{{ other.whose }}</span>
                    <Icon name="arrow-right" :class="ARROW" />
                    <span class="text-2xs text-muted">{{ other.rule }}</span>
                </span>
            </div>

            <dl class="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1.5">
                <dt><Icon name="key" class="text-subtle" /></dt>
                <dd class="m-0 text-muted">{{ t(`sandbox.screenBrowser.explainer.signIns`) }}</dd>
                <dt><Icon name="exclamation-triangle" class="text-warning" /></dt>
                <dd class="m-0 text-muted">{{ t(`sandbox.screenBrowser.explainer.notAWall`) }}</dd>
            </dl>
        </div>
    </InfoHint>
</template>
