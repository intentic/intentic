import { onRuntimeChange } from "../../seams/runtime-feed.js";

// Runs what `start` starts while at least one of the owner's computers holds a socket here: from the first connection
// (now, if one already does) until the last one drops, and again from the next. Answers the unsubscribe, which stops it
// too. For a look that has nothing to read without a computer (its heartbeats, its listing, its memory): a sandbox no
// computer is connected to does not wake for it. The host hub says every connect and drop as a `hosts` change
// (peers/peer-hub.ts).
export const whileHostsConnected = (connected: () => readonly string[], start: () => () => void): (() => void) => {
    let stop: (() => void) | undefined;
    const look = (): void => {
        if (connected().length === 0) {
            stop?.();
            stop = undefined;
            return;
        }
        stop ??= start();
    };
    const unsubscribe = onRuntimeChange((domains) => {
        if (domains.includes("hosts")) {
            look();
        }
    });
    look();
    return () => {
        unsubscribe();
        stop?.();
        stop = undefined;
    };
};
