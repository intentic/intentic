import type { SandboxSummary } from "@intentic/api-contract";
import { computed, type ComputedRef, onMounted, watch } from "vue";
import { type Router, useRouter } from "vue-router";
import { announceDesktopRoster, desktopApp } from "../../../../app/environments/desktop";
import { localFace } from "../../../../app/environments/local";
import { useAuth } from "../../../../client/auth/useAuth";
import { rememberedAccount } from "../../../../client/directory/deviceDirectory";
import { SANDBOX_LIST_KEY, useSandbox } from "../../../../client/sandbox/useSandbox";
import { hereIn, page } from "../../../../lib/routes/links";
import { queryClient } from "../../../../lib/queryPersistence";
import { dockedSandbox } from "../../../../models/home/dockedSandbox";
import { masterRail } from "../../../../models/home/masterRail";
import { goToThisComputer } from "../../../../models/home/thisComputerAway";
import { arrangedSandboxes, sandboxOrder } from "../../../../models/home/sandboxOrder";
import { restartWaiting } from "../../../../models/sandbox/live/sandboxRestart";
import { GUEST_SECTION } from "../../../../models/sandbox/sandboxNav";
import { sandboxEntryPath } from "../../../../models/sandbox/sandboxScreen";
import type { SandboxPlacement } from "../../overview/placement";
import { rowPlacement, useSandboxPlacement } from "../../overview/useSandboxPlacement";
import { useFolderPlace } from "../switcherPlace";
import { useSwitchCommands } from "./useSwitchCommands";

// WHAT THE RAIL'S TOP DOES BESIDES DRAWING ITSELF (../SandboxSwitcher.vue): Alt+1…9 to the sandboxes and Alt+0 to this
// computer, the roster the desktop app is told, and the account's sandboxes asked for. Kept by whichever part stands
// for the sandboxes in a window: the rail's logo, or, on Intentic OS's screen, where the rail draws no logo, the system
// bar that lists them (shell/os/OsBar.vue). One of the two is mounted, never both.

interface SwitcherDuties {
    /** Where the open sandbox runs: the logo draws it and the roster carries it, so the two never read it twice. */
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

    // The ACTIVE row borrows the refined placement above rather than deriving its own: the tile and what the app's local
    // windows are told of it are the same sandbox, and a glyph that changed between them would read as two answers.
    const placementFor = (option: SandboxSummary): SandboxPlacement =>
        // allow(sandbox-scope): the roster marks the row this window is on, which is the active sandbox by definition
        option.id === sandbox.activeSandboxId.value && placement.value !== undefined ? placement.value : rowPlacement(option);

    // A pick is a navigation into the sandbox, where it was last left: its address names it, which selects it
    // (router/shellGates.ts), and Back undoes the switch. A local window opens the workspace on it through the app.
    const pick = (option: SandboxSummary): void => {
        if (local) {
            void openFromFolder(option.id);
            return;
        }
        void router.push(sandboxEntryPath(option.id));
    };

    // THIS COMPUTER, the desktop app's other face: its own window on a folder of this computer, with This device beside it
    // (the app's local shell). The app swaps the two in one frame. An app older than the local shell opens its own card for
    // the same link, which is this computer too. A place of the same rank as the sandboxes (2026-11-10, the owner: switching
    // between the two must feel like switching sandboxes): first on the unrolled rail in both faces, and on Alt+0 in the
    // workspace. Not in the account menu, where it sat for four days (2026-11-06) and switching meant hunting at the other
    // end of the rail.
    const inDesktopApp = desktopApp() !== undefined && !local;

    // The app's local windows list these same sandboxes on their own rail and show this account at their rail's foot,
    // and can learn either only from this page (desktop.ts `announceDesktopRoster`): told on mount and again whenever a
    // row, its mark or the account changes.
    // (2026-11-09) Each row carries the logo thumbnail this device remembers (client/directory/logoThumbnail.ts), and a list
    // the platform never gave is not told as an empty one: a cold load whose list failed has no rows yet, which the app
    // would otherwise take for an account with none left (setup_link.rs keeps its rows for an empty list too).
    const { user } = useAuth();
    if (inDesktopApp) {
        const rememberedLogo = (id: string): string | undefined => {
            const email = user.value?.email;
            const image = email === undefined ? undefined : rememberedAccount(email)?.sandboxes.find((entry) => entry.id === id)?.image;
            return image ?? undefined;
        };
        watch(
            () =>
                [
                    switchable.value.map((option) => {
                        const image = rememberedLogo(option.id);
                        const row = { id: option.id, name: option.name, place: placementFor(option).kind, shared: option.tier !== `owner` };
                        return image === undefined ? row : { ...row, image };
                    }),
                    user.value === null ? undefined : { email: user.value.email, name: user.value.name, image: user.value.image },
                    // The sandbox Intentic OS's dock holds, whose windows the app keeps where the reader is.
                    dockedSandbox.value,
                ] as const,
            ([rows, account, docked]) => {
                const listed = queryClient.getQueryState(SANDBOX_LIST_KEY)?.status === `success`;
                if (rows.length === 0 && account !== undefined && !listed) {
                    return;
                }
                announceDesktopRoster(rows, account, docked);
            },
            { immediate: true },
        );
    }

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
 * The open sandbox's settings, the door its logo is: the hub a guest may open, and Environment while a rebuild waits there
 * for the owner's restart, so the press lands on the button that ends the wait.
 */
export const openSandboxSettings = (router: Router, active: SandboxSummary | undefined): void => {
    if (active !== undefined) {
        const section = active.tier === `guest` ? GUEST_SECTION : restartWaiting(active.id) === undefined ? undefined : `environment`;
        void router.push(hereIn(active.id, page.sandboxSettings(section)));
    }
};
