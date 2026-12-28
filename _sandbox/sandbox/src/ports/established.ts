import { tcpRows } from "../system/resources/proc/listener-tables.js";
import { readFile } from "node:fs/promises";
import { undefinedIfMissing } from "@intentic/base/errors";

// A recorded preview knows only the port. A resolved panel also knows which TCP family it serves.
type Target = { readonly port: number; readonly host?: "127.0.0.1" | "::1" };

export const anyConnected = async (
    targets: readonly Target[],
    read = (path: string): Promise<string> => readFile(path, "utf8"),
): Promise<boolean> => {
    if (!targets.length) {
        return false;
    }
    const [tcp, tcp6] = await Promise.all([read("/proc/net/tcp"), read("/proc/net/tcp6").catch(undefinedIfMissing)]);
    const ports = (table: string) => new Set(tcpRows(table, "01").map(({ port }) => port));
    const v4 = ports(tcp);
    const v6 = ports(tcp6 ?? "");
    return targets.some(({ port, host }) => (host !== "::1" && v4.has(port)) || (host !== "127.0.0.1" && v6.has(port)));
};
