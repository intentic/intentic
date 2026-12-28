import { panePids } from "../terminal/terminal-session.js";
import { cachedScan, fingerprintOf, listenerRows, type ListeningPort, scanListeningPorts, socketHolders, withOwningSessions } from "./port-scan.js";

// Tmux keeps a change-aware listing. A pane can change without any socket changing.
const observe = async () => {
    const [rows, panes] = await Promise.all([listenerRows(), panePids("current")]);
    return { rows, panes, key: fingerprintOf(rows) + JSON.stringify([...panes].sort(([a], [b]) => a - b)) };
};

export const ownedFingerprint = async (): Promise<string> => (await observe()).key;

export const scanPortsWith = (): (() => Promise<ListeningPort[]>) => {
    // Kept between scans, so one walks the process table only for sockets it has not placed yet.
    const holders = socketHolders();
    return cachedScan(async ({ rows, panes }) => withOwningSessions(await scanListeningPorts("/proc", holders, rows), panes), observe, {
        key: (sample) => sample.key,
    });
};
