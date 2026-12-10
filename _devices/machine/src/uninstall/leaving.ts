import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { hostLeavingUrl } from "@intentic/sandbox-contract/protocol/doors/host-protocol";
import { HOST_LEFT_REASON_MAX, type HostLeft } from "@intentic/sandbox-contract/schemas/hosts";
import type { HostLink } from "../device/config.js";

/* TELLING EACH SANDBOX THIS COMPUTER IS LEAVING (2026-12-09), just before an uninstall unlinks it: what goes (the agent,
   or only that sandbox's link) and what started it. Without it a sandbox learned only that the socket dropped: on 12-08
   Intentic was removed from jurek and nothing there said so for 27 hours. The sandbox tells its owner at once with these
   words (its hosts/away/). Best effort, every link at once and each for a few seconds at most: a sandbox that is
   offline, asleep or slow must never hold an uninstall up or fail it, and notices the computer is gone by itself. */

const LEAVING_TIMEOUT_MS = 3_000;

// The process that ran this one, by name, where that is cheap to read: Linux's /proc and macOS's ps. Windows has no
// cheap way (a CIM query costs a PowerShell start), and there `ic uninstall` says what started it instead.
const parentName = (): string | undefined => {
    try {
        if (process.platform === "linux") {
            return readFileSync(`/proc/${process.ppid}/comm`, "utf8").trim() || undefined;
        }
        if (process.platform === "darwin") {
            const command = execFileSync("ps", ["-o", "comm=", "-p", String(process.ppid)], { encoding: "utf8", timeout: 2_000 }).trim();
            return command === "" ? undefined : basename(command);
        }
    } catch {
        // allow(silent-catch): a parent that cannot be read leaves the reason without its name, which is all it adds
    }
    return undefined;
};

/** What the sandboxes are told started it: INTENTIC_UNINSTALL_BY verbatim when set (ic uninstall sets it), else the
 * command run here and, where cheap, the program that ran it. Cut to what a sandbox reads. */
export const leavingReason = (command: string, env: NodeJS.ProcessEnv = process.env, parent: () => string | undefined = parentName): string => {
    const said = env["INTENTIC_UNINSTALL_BY"]?.trim();
    if (said !== undefined && said !== "") {
        return said.slice(0, HOST_LEFT_REASON_MAX);
    }
    const from = parent();
    return `${command} was run on this computer${from === undefined ? "" : ` (from ${from})`}`;
};

// How a leaving is sent: fetch, or a suite's stand-in.
type Post = (url: string, init: RequestInit) => Promise<Response>;

// One sandbox told, on the link token about to be dropped; whether it answered yes.
const tellOne = async (link: Pick<HostLink, "sandboxUrl" | "token">, left: HostLeft, timeoutMs: number, post: Post): Promise<boolean> => {
    try {
        const response = await post(hostLeavingUrl(link.sandboxUrl), {
            method: "POST",
            headers: { authorization: `Bearer ${link.token}`, "content-type": "application/json" },
            body: JSON.stringify(left),
            signal: AbortSignal.timeout(timeoutMs),
        });
        return response.ok;
    } catch {
        // allow(silent-catch): best effort; a sandbox that did not hear sees the computer gone by itself
        return false;
    }
};

/** Tells every link this computer is leaving, all at once; answers the sandboxes that did not say they heard. Never throws. */
export const tellLeaving = async (
    links: readonly Pick<HostLink, "sandboxUrl" | "token">[],
    left: HostLeft,
    { timeoutMs = LEAVING_TIMEOUT_MS, post = fetch }: { readonly timeoutMs?: number; readonly post?: Post } = {},
): Promise<readonly string[]> => {
    const heard = await Promise.all(links.map((link) => tellOne(link, left, timeoutMs, post)));
    return links.filter((_link, at) => heard[at] !== true).map((link) => link.sandboxUrl);
};
