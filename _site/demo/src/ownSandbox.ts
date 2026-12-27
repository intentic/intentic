import { demoState } from "./states";

// THE SANDBOX A PC WITH INTENTIC OS CAME WITH, still being made: what the desktop app tells a page on such a PC before it
// loads. Read on Home's first run (`?mode=first`), the page an account with no other sandbox stands on meanwhile.
const asked = demoState(`ownSandbox`);

export const installOwnSandbox = (): void => {
    if (asked === undefined) {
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
