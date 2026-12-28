import { freePort } from "@intentic/base/fs";
import { listenerRows, socketHolders, withOwningSessions } from "./port-scan.js";

// For children that require a fixed PORT before spawn. A closed probe is only a candidate.
// Keep concurrent starts apart, then check the actual listener before handing it private traffic.
const recent = new Set<number>();
export const portCandidate = async (): Promise<number> => {
    for (let attempt = 0; attempt < 8; attempt++) {
        const port = await freePort();
        if (recent.has(port)) {
            continue;
        }
        recent.add(port);
        if (recent.size > 256) {
            recent.delete(recent.values().next().value!);
        }
        return port;
    }
    throw new Error("Could not assign a distinct loopback port after eight attempts.");
};

const holdersOf = socketHolders();

// Services and CDP dial IPv4. A single listener must belong to this launch, including a
// grandchild of a shell wrapper or a service still in the session after reparenting.
export const servesChild = async (port: number, pid: number): Promise<boolean> => {
    const rows = await listenerRows();
    const candidates = rows.filter((row) => row.port === port && row.forwardable);
    const v4 = candidates.filter((row) => row.host === "127.0.0.1");
    const matches = v4.length ? v4 : candidates.filter((row) => row.address === "0".repeat(32));
    if (matches.length !== 1) {
        return false;
    }
    const row = matches[0]!;
    const owner = (await holdersOf(new Set([row.inode]), new Set(rows.map(({ inode }) => inode)))).get(row.inode);
    if (owner === undefined) {
        return false;
    }
    const [claimed] = await withOwningSessions([{ port, host: row.host, forwardable: true, pid: owner }], new Map([[pid, "child"]]));
    return claimed?.pane === pid;
};
