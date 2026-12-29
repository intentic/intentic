<!-- A TAB NOBODY LOOKS AT KEEPS THE COMPUTER AT WORK (2026-12-29): which one, in a row over the page that is in front, and what
     to do about it. Asleep, it is as it was when it is looked at again; one that would lose something by that is only gone to
     (the app's browser/busy.rs). -->
<script setup lang="ts">
import { Button, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { LocalBrowserAct, LocalBrowserBusy } from "../../app/environments/localHost";

const { busy, name, act } = defineProps<{
    busy: LocalBrowserBusy;
    name: string;
    act: (asked: LocalBrowserAct) => void;
}>();

const t = useT();
</script>

<template>
    <div class="flex shrink-0 items-center gap-x-3 border-t border-line bg-card px-3 py-1.5 text-xs">
        <span class="flex min-w-0 items-center gap-1.5 text-content" role="status">
            <Icon name="cpu" class="shrink-0 text-2xs text-warning" />
            <span class="truncate">{{ t(`local.browser.busy.slows`, { name }) }}</span>
        </span>
        <span class="ml-auto flex shrink-0 items-center gap-1.5">
            <Button
                size="small"
                :tier="busy.rests ? `boring` : `accent`"
                :label="t(`local.browser.busy.go`)"
                @click="act({ do: `select`, id: busy.tab })"
            />
            <Button
                v-if="busy.rests"
                size="small"
                tier="accent"
                :label="t(`local.browser.busy.rest`)"
                @click="act({ do: `busy`, id: busy.tab, rests: true })"
            />
            <button
                type="button"
                :class="ui.iconButton({ round: true })"
                :aria-label="t(`ui.action.dismiss`)"
                @click="act({ do: `busy`, id: busy.tab, rests: false })"
            >
                <Icon name="times" class="text-2xs" />
            </button>
        </span>
    </div>
</template>
