import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import type { DownloadOrigin, SendSource } from "@intentic/sandbox-contract/schemas/sends";
import type { OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { assertPerson } from "../hosts/files/assert-person.js";
import { openComputerFile } from "../hosts/files/open-computer-file.js";
import { refusedWith } from "../http/refusal.js";
import { placedFor } from "../s2s/messages/message-readers.js";
import { askerDepsOf } from "../s2s/s2s-wiring.js";
import { planEntries } from "../workspace/files/download/workspace-download.js";
import { zipChunks, zipLength } from "../workspace/files/download/workspace-zip.js";
import { downloadPlan } from "../workspace/workspace-reads.js";
import { SendFailed } from "./jobs.js";
import { dropUpload, uploadedFile } from "./uploads.js";

// WHERE A SENT FILE IS READ FROM, each kind asked for as the caller may read it anyway: a file of the workspace behind
// their fence, a message's to whoever is shown its thread, a connected computer's to a maintainer. Every one is a name, its
// exact length and its bytes, which is all a target needs.

export interface OpenedSource {
    readonly name: string;
    readonly size: number;
    readonly bytes: (signal: AbortSignal) => AsyncIterable<Uint8Array>;
    // Where it came from, for the Downloads it is put in here.
    readonly from?: DownloadOrigin;
    // The message it is a file of.
    readonly message?: { readonly id: string; readonly name: string };
    // Lets go of what was kept for this send alone.
    readonly done?: () => Promise<void>;
}

/** A source looked up and allowed, its bytes not yet asked for: what is refused is refused while the person looks. */
export interface FoundSource {
    readonly name: string;
    readonly open: (signal: AbortSignal) => Promise<OpenedSource>;
}

export type SourceDeps = Pick<Services, "agents" | "workspaceScope" | "boot" | "s2s" | "ownerEmail" | "members" | "workspace" | "auth" | "hostHub">;

const fileOnDisk = (path: string, name: string, size: number): OpenedSource => ({
    name,
    size,
    bytes: () => (size === 0 ? (async function* () {})() : createReadStream(path, { end: size - 1, highWaterMark: 1024 * 1024 })),
});

const workspaceSource = async (deps: SourceDeps, context: OrpcContext, source: Extract<SendSource, { kind: "workspace" }>): Promise<FoundSource> => {
    const plan = await downloadPlan(deps, context, source, source.paths);
    const [only] = plan.items;
    if (only === undefined) {
        throw refusedWith(400, "pick a file to send");
    }
    if (plan.items.length === 1 && (await stat(only.target)).isFile()) {
        const name = basename(only.target);
        return { name, open: async () => fileOnDisk(only.target, name, (await stat(only.target)).size) };
    }
    return {
        name: plan.filename,
        open: async () => {
            // Stored rather than deflated, so its length is known before a byte is read: a target is told it first.
            const entries = (await planEntries(plan)).map((entry) => ({ ...entry, method: 0 as const }));
            const size = zipLength(entries);
            if (size === undefined) {
                throw new Error("sends: a stored archive has no length");
            }
            return { name: plan.filename, size, bytes: () => zipChunks(entries, true) };
        },
    };
};

const messageSource = async (deps: SourceDeps, context: OrpcContext, source: Extract<SendSource, { kind: "message" }>): Promise<FoundSource> => {
    const { message, name } = source;
    const placed = await placedFor(deps.s2s, askerDepsOf(deps), context, message);
    const row = await deps.s2s.contacts.get(placed.thread.contact);
    const contact = {
        kind: "contact" as const,
        contact: placed.thread.contact,
        name: row?.name ?? row?.document.name ?? placed.thread.legacy?.sandboxName ?? "",
    };
    return {
        name,
        open: async () => {
            const opened = await deps.s2s.threads.openFile(message, name);
            if (opened === undefined) {
                throw new SendFailed(`${name} is no longer in that message.`);
            }
            return {
                name,
                size: opened.size,
                bytes: () => opened.bytes(),
                ...(placed.message.direction === "in" ? { from: contact, message: { id: message, name } } : {}),
            };
        },
    };
};

const uploadSource = async (deps: SourceDeps, source: Extract<SendSource, { kind: "upload" }>): Promise<FoundSource> => {
    const { root } = deps.workspace;
    const held = await uploadedFile(root, source.upload);
    if (held === undefined) {
        throw refusedWith(404, `${source.name} did not arrive here. Pick it again.`);
    }
    return {
        name: source.name,
        open: async () => ({ ...fileOnDisk(held.path, source.name, held.size), done: async () => dropUpload(root, source.upload) }),
    };
};

const nameOn = (path: string): string => path.replace(/[/\\]+$/u, "").replace(/^.*[/\\]/u, "");

// The computer's own rules say what of it may be read, on every piece; whoever asks needs Full access here first.
const computerSource = (deps: SourceDeps, context: OrpcContext, { computer, path }: Extract<SendSource, { kind: "computer" }>): FoundSource => {
    assertPerson(deps, context);
    return {
        name: nameOn(path),
        open: async (signal) => {
            const opened = await openComputerFile(deps, computer, path, signal);
            const name = opened.kind === "tar" ? `${opened.name}.tar` : opened.name;
            return {
                name,
                size: opened.size,
                async *bytes() {
                    try {
                        yield* opened.body;
                    } catch (error) {
                        signal.throwIfAborted();
                        throw new SendFailed(`${computer} stopped answering before ${name} was all here.`, { cause: error });
                    }
                },
                from: { kind: "computer", name: computer },
                // Closes the computer's half of one that was never read, or not to its end.
                done: async () => opened.body.cancel().catch(() => undefined),
            };
        },
    };
};

/** Finds what `source` names and settles that the caller may send it; an ORPC refusal where they may not, or it is gone. */
export const findSource = async (deps: SourceDeps, context: OrpcContext, source: SendSource): Promise<FoundSource> => {
    switch (source.kind) {
        case "workspace":
            return workspaceSource(deps, context, source);
        case "message":
            return messageSource(deps, context, source);
        case "upload":
            return uploadSource(deps, source);
        case "computer":
            return computerSource(deps, context, source);
    }
};
