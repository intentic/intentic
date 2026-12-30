import type { SandboxSummary, User } from "@intentic/api-contract";
import { computed, type Ref, watch } from "vue";
import { announceDesktopRoster } from "../../app/environments/desktop";
import { announceDesktopApps, desktopTakesApps } from "../../app/environments/presence/desktopApps";
import { announceDesktopFolders, desktopTakesFolders } from "../../app/environments/presence/desktopFolders";
import { announceDesktopPresence, desktopTakesPresence } from "../../app/environments/presence/desktopPresence";
import { desktopWorkspace } from "../../app/environments/desktopWorkspace";
import { useAuth } from "../../client/auth/useAuth";
import { rememberedAccount } from "../../client/directory/deviceDirectory";
import { seenOnThisComputer } from "../../client/endpoint/onThisComputer";
import { SANDBOX_LIST_KEY, useSandbox } from "../../client/sandbox/useSandbox";
import { followPinnedApps } from "../../features/run/apps/pinnedApps";
import { followOwnFolders } from "../../features/workspace/places/ownFolders";
import type { SandboxPlacement } from "../../features/sandbox/overview/placement";
import { rowPlacement, useSandboxPlacement } from "../../features/sandbox/overview/useSandboxPlacement";
import { queryClient } from "../../lib/queryPersistence";
import { windowRole } from "../../lib/windows/windowRole";
import { arrangedSandboxes } from "../../models/home/sandboxOrder";
import { useSandboxPresence } from "../../models/home/useSandboxPresence";
import { mirrored } from "../../workbench/window/onScreen";

// WHAT THIS COMPUTER'S RAIL KNOWS OF THE ACCOUNT'S SANDBOXES, told to the desktop app by the workspace's page
// (2026-12-21): the app's windows on a folder of this computer list the same sandboxes on their own rail and show this
// account at their rail's foot, can learn neither who is signed in nor how a sandbox stands by themselves, and draw what
// this page last said. A runner of the main window (shell/editorRunners.ts), whatever its own rail shows: until then the
// roster was told by the rail's logo, which the rail unrolled onto every sandbox does not draw, so an order dragged there reached This computer only once the rail had been folded. Nothing on any page but the app's
// workspace.

/** Whose rail it is and how the app is told: this page's session and the app's own links, unless a suite hands its own. */
interface RailTelling {
    readonly user: Readonly<Ref<User | null>>;
    readonly roster: typeof announceDesktopRoster;
    readonly presence: typeof announceDesktopPresence;
    readonly apps: typeof announceDesktopApps;
    readonly folders: typeof announceDesktopFolders;
}
const telling = (): RailTelling => ({
    user: useAuth().user,
    roster: announceDesktopRoster,
    presence: announceDesktopPresence,
    apps: announceDesktopApps,
    folders: announceDesktopFolders,
});

// Who the rail lists, where each runs and in what order, and the account: told at the start and whenever any of it
// changes. (2026-11-09) Each row carries the logo thumbnail this device remembers (client/directory/logoThumbnail.ts).
const tellRoster = ({ user, roster }: RailTelling): void => {
    const { sandboxes, activeSandboxId } = useSandbox();
    const placement = useSandboxPlacement();
    const rememberedLogo = (id: string): string | undefined => {
        const email = user.value?.email;
        const image = email === undefined ? undefined : rememberedAccount(email)?.sandboxes.find((entry) => entry.id === id)?.image;
        return image ?? undefined;
    };
    // The ACTIVE row borrows the refined placement the logo draws rather than deriving its own: they are the same sandbox,
    // and a glyph that changed between them would read as two answers.
    const placementFor = (box: SandboxSummary): SandboxPlacement =>
        // The roster marks the row this window is on, which is the active sandbox by definition
        box.id === activeSandboxId.value && placement.value !== undefined ? placement.value : rowPlacement(box);
    const rows = computed(() =>
        arrangedSandboxes(sandboxes.value).map((box) => {
            const image = rememberedLogo(box.id);
            const own = box.tier === `owner`;
            const row = {
                id: box.id,
                name: box.name,
                place: placementFor(box).kind,
                shared: !own,
                ...(seenOnThisComputer(box.id) ? { here: true as const } : {}),
                ...(own && box.daemonUrl !== null ? { address: box.daemonUrl } : {}),
            };
            return image === undefined ? row : { ...row, image };
        }),
    );
    watch(
        () => [rows.value, user.value] as const,
        ([listed, account]) => {
            // Nobody known yet is no sign-out, which is told as one where it happens (client/auth/accountTeardown.ts). And a
            // list the platform never gave is not told as an empty one: a cold load whose list failed has no rows yet, which
            // the app would otherwise take for an account with none left (setup_link.rs keeps its rows for one too).
            if (account === null || (listed.length === 0 && queryClient.getQueryState(SANDBOX_LIST_KEY)?.status !== `success`)) {
                return;
            }
            roster(listed, { email: account.email, name: account.name, image: account.image });
        },
        { immediate: true },
    );
};

// How each of them stands: read here while this page is looked at, and while This computer's rail is, which draws it in
// this page's place (onScreen.ts `mirrored`). At the ambient pace a rail reads its other sandboxes at.
const AMBIENT_MS = 45_000;
const FOLDERS_MS = 300_000;
const tellPresence = (tell: RailTelling[`presence`]): void => {
    const presence = useSandboxPresence({ everyMs: AMBIENT_MS, shown: mirrored });
    watch(presence, (boxes) => (boxes.size === 0 ? undefined : tell([...boxes.values()])), { immediate: true });
};

export const startThisComputerRail = (through: RailTelling = telling()): void => {
    if (!desktopWorkspace() || windowRole !== `main`) {
        return;
    }
    tellRoster(through);
    if (desktopTakesPresence()) {
        tellPresence(through.presence);
    }
    // What the pinned ones have in them, for a new tab of Intentic Browser's, at the same pace.
    if (desktopTakesApps()) {
        followPinnedApps({ shown: mirrored, everyMs: AMBIENT_MS }, through.apps);
    }
    // And the folders in the one this PC came with, which come and go far slower and are listed whole each time.
    if (desktopTakesFolders()) {
        followOwnFolders({ shown: mirrored, everyMs: FOLDERS_MS }, through.folders);
    }
};
