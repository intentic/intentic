import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { browserHasBar } from "../app/environments/presence/intenticBrowser";
import { activeSandboxId } from "../app/storage/activeSandbox";
import { assistantWord } from "../models/home/assistantSandbox";
import { assistantDoor } from "../models/sandbox/sandboxScreen";
import { showsHomeChat } from "../lib/routes/home";
import { here, isPage, page } from "../lib/routes/links";
import { isPlaceTab } from "../lib/routes/placeTab";
import { type BarControl, barControls, barHasControls, useBarOver } from "../workbench/bar/barControls";
import type { BuiltinCommand } from "../workbench/commands/builtinCommands";
import { runCommand } from "../workbench/commands/useCommands";

// WHAT A SANDBOX HAS ON INTENTIC BROWSER'S BAR (2026-12-25): what the view on screen would have in a header of its own
// (workbench/bar/barControls.ts), then its assistant, which its logo opens where a rail draws one, the search over all of
// it, and its settings. Only what is wanted from every page of it and has no place of its own on the screen there: what a rail tile already
// says is not said again over it.
//
// THE MIDDLE IS ALWAYS A SEARCH: the view's own where it has one, and else the one over everything, so it is in one place
// from page to page and only what it looks through changes.

const SEARCH: BuiltinCommand = `workspace.goToAnything`;

/** Keeps them there while the shell is up; nothing anywhere else. */
export const useBrowserBar = (): void => {
    if (!browserHasBar()) {
        return;
    }
    const t = useT();
    const route = useRoute();
    const router = useRouter();
    const controls = computed<readonly BarControl[]>(() => {
        if (activeSandboxId.value === undefined) {
            return [];
        }
        const own = barControls.value;
        if (isPlaceTab(route)) {
            // The search of its files, or of its contacts, is all of it: the rest is over the sandbox's own tab.
            return own;
        }
        const isMiddle = barHasControls() && !own.some((control) => control.centre === true);
        return [
            ...own,
            {
                id: `assistant`,
                icon: `home`,
                label: assistantWord(activeSandboxId.value),
                on: showsHomeChat(route),
                press: () => void router.push(assistantDoor(route)),
            },
            {
                id: `search`,
                icon: `search`,
                label: t(`ui.searchBar.search`),
                ...(isMiddle ? { centre: true } : {}),
                press: () => void runCommand({ owner: `builtin`, command: SEARCH }, `menu`),
            },
            {
                id: `settings`,
                icon: `sliders-h`,
                label: t(`shared.settings`),
                on: isPage(route, `sandboxSettings`),
                press: () => void router.push(here(page.sandboxSettings())),
            },
        ];
    });
    useBarOver(controls);
};
