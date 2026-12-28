/* THIS SANDBOX'S OWN LINK TO ITS EDGE, for the sentence about a computer that is not connected. Every computer dials in
   through that edge, so when the link drops they all vanish at once, and saying each one is "asleep, offline, or its agent
   isn't running" sends the person to wake a computer that never slept (2026-12-28: omen, for three minutes). A process
   has one such link, which netd reports (bootstrap/netd-door.ts); a sandbox with no edge never hears a report. */

// When the link dropped, in epoch ms; undefined while it is up, or was never reported down.
let downSince: number | undefined;

export const noteOwnLink = (connected: boolean, now: number = Date.now()): void => {
    downSince = connected ? undefined : (downSince ?? now);
};

/** What to say of anything that dials in from outside while this sandbox's own link is down; undefined while it is up. */
export const ownLinkDown = (): string | undefined =>
    downSince === undefined
        ? undefined
        : `this sandbox's own connection to the internet dropped at ${new Date(downSince).toISOString().slice(11, 19)} UTC, which cuts off every computer that reaches it from outside. It reconnects by itself, and so do they.`;

/** Why `id` is not connected: this sandbox's own link while that is down, `usual` otherwise. The first words never change (_extensions/pipelines owner-steps.ts reads them). */
export const notConnected = (id: string, usual: string): string =>
    `"${id}" is not connected right now: ${ownLinkDown() ?? usual}`;
