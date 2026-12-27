import { sleep, withTimeout } from "@intentic/base/async";
import { nextTick, watch } from "vue";
import { accountPreferencesWorn } from "../../app/accountPreferences";
import { useAuth } from "../../client/auth/useAuth";
import { rememberedAccount } from "../../client/directory/deviceDirectory";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { switchableSandboxes } from "../../models/sandbox/live/roster";

// WHAT A NEW TAB OF INTENTIC BROWSER SHOWS OF AN ACCOUNT IT HAS FROM THIS PAGE ALONE, so a page that gives its place to one
// after a sign-in (signInDialog.ts) first tells it: the sandboxes with their logos (shell/rail/thisComputerRail.ts, as this
// device remembers them, features/sandbox/recovery/rememberSandboxes.ts), and what follows the account, the pinned ones
// among it (app/preferences/desktopPreferences.ts).

// A list the platform does not give in this long is asked for where the page goes on to instead.
const LISTED_WITHIN_MS = 8_000;
// A new tab without the logos is still one to choose on.
const TOLD_WITHIN_MS = 2_500;
// What tells the app runs behind what it watches, the preferences once a change of several has settled.
const SAID_AFTER_MS = 100;

const allRemembered = (ids: readonly string[]): Promise<void> =>
    new Promise((resolve) => {
        const stop = watch(
            () => {
                const held = rememberedAccount(useAuth().user.value?.email)?.sandboxes ?? [];
                return ids.every((id) => held.some((entry) => entry.id === id));
            },
            (all) => {
                if (all) {
                    // after the first call too, whose answer `stop` is not there for yet.
                    void nextTick(() => stop());
                    resolve();
                }
            },
            { immediate: true },
        );
    });

/** Whether the account just signed in has a sandbox to choose there, answered once the app was told of them. */
export const newTabHasSandboxes = async (): Promise<boolean> => {
    // a list nobody could give is the page's own to say, where it goes on to.
    const rows = await withTimeout(useSandbox().list(), LISTED_WITHIN_MS).catch(() => undefined);
    const offered = switchableSandboxes(rows ?? []);
    if (offered.length === 0) {
        return false;
    }
    // late, they are missing from the new tab until a sandbox is open; nobody waits longer for a picture.
    await withTimeout(Promise.all([allRemembered(offered.map((box) => box.id)), accountPreferencesWorn()]), TOLD_WITHIN_MS).catch(() => undefined);
    await sleep(SAID_AFTER_MS);
    return true;
};
