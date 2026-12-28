import type { ComputerFileInput } from "@intentic/sandbox-contract/schemas/computer-files";
import { rawRouteUrl } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { elementAddress } from "../../client/endpoint/elementAddress";
import { useEndpoint } from "../../client/endpoint/useEndpoint";
import { sandboxBlobProgress, sandboxError, sandboxRequest } from "../../client/sandbox/sandboxClient";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { saveAddress } from "../../lib/files/saveBlob";

// ONE FILE'S BYTES OFF A CONNECTED COMPUTER, behind a pass for that file alone: a player and a download carry no session,
// so what they load is named by it (models/workspace/files/mediaUrl.ts likewise). Getting the pass opens the file on the
// computer once, so one that cannot be read is refused in words before anything is drawn or saved.

// allow(route-literal): the daemon's byte route, never an address of the app's own pages.
const ticketed = async (file: ComputerFileInput): Promise<string> => {
    const { ticket } = await sandboxRpc.computerFiles.ticket(file);
    return `${rawRouteUrl(`GET /computer-files/raw`)}?ticket=${encodeURIComponent(ticket)}`;
};

const whole = (path: string): string => elementAddress(`${useEndpoint().daemonBase.value ?? ``}${path}`);

/** Where a player plays it from, in ranges as it goes. */
export const computerFileAddress = async (file: ComputerFileInput): Promise<string> => whole(await ticketed(file));

/** Saved by the browser under its own name, as any download. */
export const saveComputerFile = async (file: ComputerFileInput, name: string): Promise<void> =>
    saveAddress(whole(`${await ticketed(file)}&download=1`), name);

export const readComputerFile = async (file: ComputerFileInput, onProgress: (loaded: number) => void, signal: AbortSignal): Promise<Blob> =>
    await sandboxBlobProgress(await ticketed(file), onProgress, { signal });

/** Its first `most` bytes, and the read let go there: enough of a log to look at, whatever its length. */
export const readComputerFileStart = async (file: ComputerFileInput, most: number, signal: AbortSignal): Promise<Blob> => {
    const path = await ticketed(file);
    const response = await sandboxRequest(path, { signal });
    if (!response.ok) {
        throw await sandboxError(response, { method: `GET`, path });
    }
    if (response.body === null) {
        return new Blob([]);
    }
    const reader = response.body.getReader();
    const pieces: Uint8Array<ArrayBuffer>[] = [];
    let held = 0;
    while (held < most) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        pieces.push(value.slice(0, most - held));
        held += value.byteLength;
    }
    await reader.cancel();
    return new Blob(pieces);
};
