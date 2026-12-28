import type { SandboxSummary } from "@intentic/api-contract";
import { sandboxIdOfDaemonUrl } from "@intentic/sandbox-contract/ids/hostnames";
import { provideSandboxFaces } from "@intentic/ui";
import { useSandbox } from "./useSandbox";

type Row = Pick<SandboxSummary, `name` | `image` | `daemonUrl`>;

const hostOf = (url: string): string | undefined => (URL.canParse(url) ? new URL(url).host.toLowerCase() || undefined : undefined);

/**
 * The account's sandbox a recorded address is of: by the id minted into it, which stays when the sandbox is served from
 * another zone, else by the host as written, for one behind a domain of its owner's. Pure.
 */
export const sandboxAt = <R extends Row>(url: string, rows: readonly R[]): R | undefined => {
    const id = sandboxIdOfDaemonUrl(url);
    const host = hostOf(url);
    return rows.find(({ daemonUrl }) => {
        if (daemonUrl === null) {
            return false;
        }
        return id === undefined ? host !== undefined && hostOf(daemonUrl) === host : sandboxIdOfDaemonUrl(daemonUrl) === id;
    });
};

/**
 * The kit's sandboxes by address (`SandboxMark`), read off the reader's own list. Called once at boot (main.ts). The name
 * and logo alone leave here, never the row: extensions read them, and an owner's row holds the sandbox's connect token.
 */
export const installSandboxFaces = (): void => {
    const { sandboxes } = useSandbox();
    provideSandboxFaces((url) => {
        const row = sandboxAt(url, sandboxes.value);
        return row === undefined ? undefined : { name: row.name, image: row.image };
    });
};
