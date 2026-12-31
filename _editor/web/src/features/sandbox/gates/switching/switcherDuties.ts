import type { SandboxSummary } from "@intentic/api-contract";
import { computed, type ComputedRef, onMounted } from "vue";
import { type RouteLocationNormalizedLoaded, useRouter } from "vue-router";
import { desktopApp } from "../../../../app/environments/desktop";
import { inIntenticBrowser } from "../../../../app/environments/presence/intenticBrowser";
import { localFace } from "../../../../app/environments/local";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { showsHomeChat } from "../../../../lib/routes/home";
import { hereIn, page } from "../../../../lib/routes/links";
import { masterRail } from "../../../../models/home/masterRail";
import { goToThisComputer } from "../../../../models/home/thisComputerAway";
import { arrangedSandboxes, sandboxOrder } from "../../../../models/home/sandboxOrder";
import { restartWaiting } from "../../../../models/sandbox/live/sandboxRestart";
import { GUEST_SECTION } from "../../../../models/sandbox/sandboxNav";
import { pickedPath } from "../../../../models/sandbox/sandboxScreen";
import { doorTo } from "../../../../workbench/navigation/doors";
import type { SandboxPlacement } from "../../overview/placement";
import { useSandboxPlacement } from "../../overview/useSandboxPlacement";
import { useFolderPlace } from "../switcherPlace";
import { useSwitchCommands } from "./useSwitchCommands";

// WHAT THE RAIL'S TOP DOES BESIDES DRAWING ITSELF (../SandboxSwitcher.vue): Alt+1…9 to the sandboxes and Alt+0 to this
// computer, and the account's sandboxes asked for. Kept by whichever part stands for the sandboxes in a window: the
// rail's logo, or in Intentic Browser, where a new tab lists them, the shell itself. One of them is mounted, never two. What the desktop app is told of them is no part's duty but the window's (shell/rail/thisComputerRail.ts), since a
// rail unrolled onto every sandbox mounts none.

interface SwitcherDuties {
    /** Where the open sandbox runs, which the logo draws. */
    readonly placement: ComputedRef<SandboxPlacement | undefined>;
}

/** The switcher's duties, for as long as the calling component lives. */
export function useSwitcherDuties(): SwitcherDuties {
    const sandbox = useSandbox();
    const router = useRouter();
    // A local window stands on a folder, not a sandbox, and its sidecar has no device registry to ask, so it reads none.
    const placement: ComputedRef<SandboxPlacement | undefined> = localFace() === undefined ? useSandboxPlacement() : computed(() => undefined);
    // The local window's own half (switcherPlace.ts): opening a sandbox through the app, its sandboxes' order.
    const { local, openFromFolder, arranged } = useFolderPlace();

    // A sandbox that never reported in has no daemon, so switching to it can only paint a connecting gate that never
    // resolves; those rows are unfinished errands on the getting-started ring, not places to switch to.
    // A local window's own folder is in the list too (it is the "sandbox" that window shows) and is not a place to switch to.
    // Both rules are roster.ts `switchableSandboxes`, in the reader's own order (sandboxOrder.ts `arrangedSandboxes`), the
    // one list Home's rail and the phone's menu draw as well, so a sandbox's place and its Alt digit match its tile's. A
    // local window keeps no order of its own (its page is another origin, whose storage never saw Home's drag): it wears
    // the order the workspace last told the app (switcherPlace.ts `arranged`).
    const switchable = computed(() => arrangedSandboxes(sandbox.sandboxes.value, local ? arranged.value : sandboxOrder.value));

    // A pick is a navigation into the sandbox, where it was last left: its address names it, which selects it
    // (router/shellGates.ts), and Back undoes the switch. A local window opens the workspace on it through the app. In a
    // tab of Intentic Browser it keeps the view on screen, of that sandbox (shellGates.ts `openNamedSandbox`).
    const pick = (option: SandboxSummary): void => {
        if (local) {
            void openFromFolder(option.id);
            return;
        }
        void router.push(pickedPath(option.id, router.currentRoute.value));
    };

    // THIS COMPUTER, the desktop app's other face: its own window on a folder of this computer, with This device beside it
    // (the app's local shell). The app swaps the two in one frame. An app older than the local shell opens its own card for
    // the same link, which is this computer too. A place of the same rank as the sandboxes (2026-11-10, the owner: switching
    // between the two must feel like switching sandboxes): first on the unrolled rail in both faces, and on Alt+0 in the
    // workspace. Not in the account menu, where it sat for four days (2026-11-06) and switching meant hunting at the other
    // end of the rail. No place of Intentic Browser's window, which the app would leave for its own.
    const inDesktopApp = desktopApp() !== undefined && !local && !inIntenticBrowser();

    // A local window asks for its list itself (switcherPlace.ts).
    onMounted(() => {
        if (!local && sandbox.sandboxes.value.length === 0) {
            void sandbox.list();
        }
    });

    // Alt+0 for this computer inside the app, Alt+1…9 for the sandboxes under it (useSwitchCommands.ts). This computer comes
    // up with its rail as this one stands (desktop.ts `openThisComputer`), lit on this one meanwhile (thisComputerAway.ts).
    useSwitchCommands(switchable, pick, inDesktopApp ? () => goToThisComputer(masterRail.value ? `unrolled` : `folded`) : undefined);

    return { placement };
}

/**
 * Where the open sandbox's settings are, for the rail's gear (shell/rail/tools/SettingsTile.vue): the hub a guest may open,
 * and Environment while a rebuild waits there for the owner's restart, so the press lands on the button that ends the wait.
 * Otherwise the section last read there (workbench/navigation/doors.ts), but not from the assistant, which would show the
 * one of them it draws itself in its own place (lib/routes/homeDetour.ts) rather than let the reader go to the settings.
 * Reactive.
 */
export const sandboxSettingsDoor = (active: SandboxSummary, route: RouteLocationNormalizedLoaded): string => {
    const section = active.tier === `guest` ? GUEST_SECTION : restartWaiting(active.id) === undefined ? undefined : `environment`;
    const hub = hereIn(active.id, page.sandboxSettings(section));
    return showsHomeChat(route) ? hub : doorTo(hub);
};
