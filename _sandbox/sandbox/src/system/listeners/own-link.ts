/* THIS SANDBOX'S OWN LINK TO ITS EDGE, for the sentence about a computer that is not connected. Every computer dials in
   through that edge, so when the link drops they all vanish at once, and saying each one is "asleep, offline, or its agent
   isn't running" sends the person to wake a computer that never slept (2026-12-28: omen, for three minutes). A process
   has one such link, which netd reports (bootstrap/netd-door.ts); a sandbox with no edge never hears a report. It is also
   the one thing here that says the internet is back the moment it is (internet.ts). */

// How the link last changed, and when, in epoch ms; undefined while nothing was ever reported of it.
let link: { readonly up: boolean; readonly since: number } | undefined;

const listeners = new Set<() => void>();

export const noteOwnLink = (connected: boolean, now: number = Date.now()): void => {
    if (link?.up === connected) {
        return;
    }
    link = { up: connected, since: now };
    if (connected) {
        for (const listener of listeners) {
            listener();
        }
    }
};

/** Since when the link has been up, in epoch ms; undefined while it is down, or was never reported. */
export const ownLinkUpSince = (): number | undefined => (link?.up === true ? link.since : undefined);

/** Hears the link come up; answers the unsubscribe. */
export const onOwnLinkUp = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

/** What to say of anything that dials in from outside while this sandbox's own link is down; undefined while it is up. */
export const ownLinkDown = (): string | undefined =>
    link === undefined || link.up
        ? undefined
        : `this sandbox's own connection to the internet dropped at ${new Date(link.since).toISOString().slice(11, 19)} UTC, which cuts off every computer that reaches it from outside. It reconnects by itself, and so do they.`;

/** Why `id` is not connected: this sandbox's own link while that is down, `usual` otherwise. The first words never change (_extensions/pipelines owner-steps.ts reads them). */
export const notConnected = (id: string, usual: string): string =>
    `"${id}" is not connected right now: ${ownLinkDown() ?? usual}`;
