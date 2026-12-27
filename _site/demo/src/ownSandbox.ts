import { demoState } from "./states";
import { DEMO_SANDBOX } from "./world/account";

// THE SANDBOX A PC WITH INTENTIC OS CAME WITH: what the desktop app tells a page on such a PC before it loads. Still being
// made, it is read on Home's first run (`?mode=first`), the page an account with no other sandbox stands on meanwhile;
// `there`, the demo's own sandbox is it, as its person finds it (`?mode=fresh&models=none&ownSandbox=there`).
const asked = demoState(`ownSandbox`);

export const installOwnSandbox = (): void => {
    if (asked === undefined) {
        return;
    }
    if (asked === `there`) {
        Object.assign(window, { __INTENTIC_OWN_SANDBOX__: { id: DEMO_SANDBOX.id, name: `ada-desktop` } });
        return;
    }
    // The editor's app/environments/presence/ownSandbox.ts reads it.
    Object.assign(window, {
        __INTENTIC_OWN_SANDBOX__: {
            id: `own`,
            name: `ada-desktop`,
            making: asked === `failed` ? { failed: `The disk of this PC is full: 4 GB are needed.` } : { share: 0.42 },
        },
    });
};
