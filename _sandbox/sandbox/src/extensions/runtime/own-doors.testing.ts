import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXTENSION_TOKEN_HEADER } from "@intentic/sandbox-contract/headers";
import { unstubbed } from "@intentic/testing";
import type { z } from "zod";
import { memorySecretVault } from "../../capabilities/capabilities-slice.testing.js";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { readWorkspaceFile } from "../../workspace/files/workspace-files.js";
import { bakedExtensions } from "../extensions-slice.testing.js";

// What the suites of the doors an extension's own code reaches share: a daemon whose baked extensions are these (each
// `acme.<name>`, its token `<name>-token`), and what a call on one carries and reads back.

export const ownDaemon = (extensions: Readonly<Record<string, object>>, over: Partial<Services> = {}): { readonly root: string; readonly services: Services } => {
    const root = mkdtempSync(join(tmpdir(), "own-doors-"));
    const extensionsDir = bakedExtensions(Object.fromEntries(Object.entries(extensions).map(([name, manifest]) => [name, { server: "dist/server.js", ...manifest }])));
    const services = unstubbed<Services>("services", {
        config: { ...testConfig, extensionsDir, historyRoot: join(root, "history") },
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        extensionSecretVault: memorySecretVault(),
        extensionBackend: unstubbed<Services["extensionBackend"]>("extensionBackend", {
            // `uninstalled-token` is one whose extension has gone since.
            verifyExtensionToken: (presented) => {
                const name = presented.replace(/-token$/u, "");
                return name in extensions || name === "uninstalled" ? { id: `acme.${name}`, permissions: [] } : undefined;
            },
        }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {}, info: () => {}, debug: () => {} }),
        ...over,
    });
    return { root, services };
};

// A call as the extension whose token this is, posting `body` when there is one.
export const as = (token: string, body?: object, signal?: AbortSignal): RequestInit => ({
    headers: { [EXTENSION_TOKEN_HEADER]: token, "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    ...(signal === undefined ? {} : { signal }),
});

// An ndjson answer's frames as they come, until `stop` lets go of it.
export const framesOf = <S extends z.ZodType>(response: Response, schema: S) => {
    const frames: z.output<S>[] = [];
    const letGo = new AbortController();
    const reading = (response.body ?? new ReadableStream<Uint8Array>())
        .pipeThrough(new TextDecoderStream())
        .pipeThrough(new TransformStream(lines()))
        .pipeTo(new WritableStream({ write: (line: string) => void frames.push(schema.parse(JSON.parse(line))) }), { signal: letGo.signal })
        .catch(() => undefined);
    return {
        frames,
        stop: async (): Promise<void> => {
            letGo.abort();
            await reading;
        },
    };
};

const lines = (): Transformer<string, string> => {
    let rest = "";
    return {
        transform: (chunk, controller) => {
            const parts = (rest + chunk).split("\n");
            rest = parts.pop() ?? "";
            for (const line of parts) {
                if (line !== "") {
                    controller.enqueue(line);
                }
            }
        },
    };
};
