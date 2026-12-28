import { open } from "node:fs/promises";
import { undefinedIfMissing } from "@intentic/base/errors";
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
    // IPv6 can be disabled. An unreadable table must not retire every desktop mirror.
    const file = await open(path).catch(undefinedIfMissing);
    if (file === undefined) {
        if (path.endsWith("tcp")) {
            throw new Error("TCP listener table is missing");
        }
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
    } finally {
        await file.close();
    }
};

/** The kernel's TCP tables, v4 and v6, each with every row that is listening and few or none that are not. */
export const listenerTables = (procRoot: string): Promise<string[]> => Promise.all(["tcp", "tcp6"].map((table) => readListenerTable(join(procRoot, "net", table))));

// Rows from the caller's network namespace. An established-connection query needs the complete table.
export const tcpRows = (table: string, state: "01" | "0A") =>
    table.split("\n").flatMap((line) => {
        const fields = line.trim().split(/\s+/u);
        if (fields[3] !== state) {
            return [];
        }
        const [address, hex] = fields[1]?.split(":") ?? [];
        const port = Number.parseInt(hex ?? "", 16);
        return address && port > 0 && port <= 65535 ? [{ address: address.toUpperCase(), port, inode: fields[9] }] : [];
    });
