import { open } from "node:fs/promises";
import { join } from "node:path";

// Whether the last whole row read is past the listeners: any state but LISTEN, the header's `st` aside.
const pastListeners = (table: string): boolean => {
    const end = table.lastIndexOf("\n");
    const state = table.slice(table.lastIndexOf("\n", end - 1) + 1, end).trim().split(/\s+/)[3];
    return state !== undefined && state !== "0A" && state !== "st";
};

// A table's listeners, read no further than the first row that is not one (2026-12-22). The kernel writes every LISTEN
// socket first and then walks its hash of connections, hundreds of thousands of buckets however few are taken: that
// walk was nearly all of the 7 ms a fingerprint took, asked every two seconds by the runtime watch and every five by
// each paired computer. A page at a time, which is as much as one read of a /proc file hands over.
const PROC_PAGE_BYTES = 4096;
const readListenerTable = async (path: string): Promise<string> => {
    // allow(silent-catch): a table that cannot be opened (no IPv6, a fixture without one) lists no listeners.
    const file = await open(path).catch(() => undefined);
    if (file === undefined) {
        return "";
    }
    try {
        const page = Buffer.alloc(PROC_PAGE_BYTES);
        let table = "";
        while (!pastListeners(table)) {
            const { bytesRead } = await file.read(page, 0, page.length, null);
            if (bytesRead === 0) {
                break;
            }
            table += page.toString("latin1", 0, bytesRead);
        }
        return table;
    } catch {
        // allow(silent-catch): as above, for a table that opened and would not read.
        return "";
    } finally {
        await file.close();
    }
};

/** The kernel's TCP tables, v4 and v6, each with every row that is listening and few or none that are not. */
export const listenerTables = (procRoot: string): Promise<string[]> => Promise.all(["tcp", "tcp6"].map((table) => readListenerTable(join(procRoot, "net", table))));
