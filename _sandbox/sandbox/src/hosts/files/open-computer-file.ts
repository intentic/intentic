import { randomBytes } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import { DEVICE_FEATURE_FILE_BROWSE, DEVICE_FEATURE_FILE_COPY } from "@intentic/sandbox-contract/schemas/hosts";
import { ORPCError } from "@orpc/server";
import type { Services } from "../../composition.js";
import { deviceClientFor } from "../devices/device-tool-relay.js";
import { closeQuietly, copyStream, TAR_DEADLINE_MS, within } from "./copy-stream.js";

// A FILE ON ONE OF THE OWNER'S COMPUTERS, OPENED FOR A PERSON (the Files page, "Send to…"). Who may ask is the caller's to
// check. What may be read is the computer's own to say, on every piece: the folders its card allows, less the places it
// keeps every sandbox out of. `computer` is a connection's key, so a Windows side and each distro are asked by name.

export type ComputerFileServices = Pick<Services, "hostHub">;

/** A call to the computer: its own refusal keeps its words, and one that never answered says so. */
export const askComputer = async <T>(computer: string, call: Promise<T>): Promise<T> => {
    try {
        return await call;
    } catch (error) {
        if (error instanceof ORPCError) {
            throw new ORPCError(error.code === "FORBIDDEN" ? "FORBIDDEN" : "CONFLICT", { message: error.message, cause: error });
        }
        throw new ORPCError("BAD_GATEWAY", { message: `"${computer}" did not answer: ${errorMessage(error)}`, cause: error });
    }
};

export interface OpenedComputerFile {
    /** What it is called on the computer; a folder's own name, without the `.tar` its bytes are. */
    readonly name: string;
    readonly size: number;
    readonly kind: "file" | "tar";
    readonly body: ReadableStream<Uint8Array>;
}

/** One file's bytes, or a folder's as a tar. The body reads as fast as it is read, and ends as an error rather than as a
 *  short file when the link drops or the bytes do not match. */
export const openComputerFile = async (
    services: ComputerFileServices,
    computer: string,
    path: string,
    signal?: AbortSignal,
): Promise<OpenedComputerFile> => {
    const client = deviceClientFor(services, computer, [{ feature: DEVICE_FEATURE_FILE_COPY, to: "hand over a file" }]);
    const copy = randomBytes(16).toString("hex");
    // A folder is packed before this answers, so it waits on the packing's bound.
    const opened = await askComputer(computer, client.copyFile({ op: "get-open", copy, path }, within(TAR_DEADLINE_MS, signal)));
    const size = opened.size ?? 0;
    return { name: opened.name ?? path, size, kind: opened.kind ?? "file", body: copyStream(client, copy, { size, signal }) };
};

export interface ComputerFileHead {
    readonly name: string;
    readonly size: number;
}

export interface OpenedSpan extends ComputerFileHead {
    /** The bytes from where it was opened up to `until`, or to the end. Unread, it is to be closed. */
    readonly read: (until?: number) => ReadableStream<Uint8Array>;
    readonly close: () => Promise<void>;
}

/** One file opened at a byte: what a player's range, and a check that a file can be read at all, ask for. A folder is refused. */
export const openComputerFileAt = async (services: ComputerFileServices, computer: string, path: string, from: number): Promise<OpenedSpan> => {
    const client = deviceClientFor(services, computer, [
        { feature: DEVICE_FEATURE_FILE_COPY, to: "hand over a file" },
        { feature: DEVICE_FEATURE_FILE_BROWSE, to: "show its files" },
    ]);
    const copy = randomBytes(16).toString("hex");
    const opened = await askComputer(computer, client.copyFile({ op: "get-open", copy, path, from }, within(TAR_DEADLINE_MS)));
    const size = opened.size ?? 0;
    return {
        name: opened.name ?? path,
        size,
        read: (until = size) => copyStream(client, copy, { size, from, until }),
        close: async () => {
            await closeQuietly(client, copy);
        },
    };
};
