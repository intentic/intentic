<script setup lang="ts">
import { formatCount, Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { BOX, BOX_FADED, BOX_GOOD, LANE } from "../../../../components/explainerAtoms";

// The (i) on Sandbox access when a route reads "Never called": why that is no verdict. Two screens of one extension,
// each with the route it calls: the one you opened has a count, the one you have not opened leaves its route reading
// exactly like a dead one. Then what to do about it, as a yes and a crossed-out no: ask whoever maintains it rather
// than cut it alone. The ledger only counts what was called (ExtensionReach.vue), so the picture claims nothing more.

const t = useT();

const CALLS = 12;
// A route as the list draws it, on a plate of its own: its glyph, its path, and what the ledger says.
const ROUTE = `flex min-w-0 items-center gap-1.5 rounded-md border border-line bg-card px-1.5 py-0.5 text-2xs`;
</script>

<template>
    <InfoHint :label="t(`sandbox.extensionRow.neverCalledWhyLabel`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.extensionRow.neverCalledExplainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Screen, the call it makes, the route as the list shows it. A path is literal in every language. -->
                <div class="grid grid-cols-[auto_1rem_minmax(0,1fr)] items-center gap-x-1.5 gap-y-2">
                    <span :class="BOX"><Icon name="window-maximize" />{{ t(`sandbox.extensionRow.neverCalledExplainer.opened`) }}</span>
                    <span class="h-px bg-line-strong" />
                    <span :class="ROUTE">
                        <Icon name="eye" class="shrink-0 text-subtle" />
                        <span class="min-w-0 flex-1 truncate font-mono text-content">/notes</span>
                        <span class="shrink-0 text-muted tabular-nums">{{
                            t(`sandbox.extensionRow.callCount`, { count: formatCount(CALLS) }, CALLS)
                        }}</span>
                    </span>

                    <span :class="BOX_FADED"><Icon name="window-maximize" />{{ t(`sandbox.extensionRow.neverCalledExplainer.notOpened`) }}</span>
                    <span class="border-t border-dashed border-line-strong" />
                    <span :class="ROUTE">
                        <Icon name="pencil" class="shrink-0 text-subtle" />
                        <span class="min-w-0 flex-1 truncate font-mono text-subtle">/export</span>
                        <span class="shrink-0 text-subtle">{{ t(`sandbox.extensionRow.neverCalled`) }}</span>
                    </span>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.extensionRow.neverCalledExplainer.sample`) }}</figcaption>
            </figure>

            <!-- What to do with one: raise it, not remove it. -->
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span :class="LANE">{{ t(`sandbox.extensionRow.neverCalledExplainer.then`) }}</span>
                <span :class="BOX_GOOD"><Icon name="comments" />{{ t(`sandbox.extensionRow.neverCalledExplainer.ask`) }}</span>
                <span :class="BOX_FADED" class="line-through"
                    ><Icon name="trash" />{{ t(`sandbox.extensionRow.neverCalledExplainer.cutAlone`) }}</span
                >
            </div>
        </div>
    </InfoHint>
</template>
