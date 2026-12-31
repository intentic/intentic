#!/usr/bin/env node
import { createHash } from "node:crypto";
import { dirname, relative } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { isObject } from "../json-object.js";
import { type CachedCode, type CodeCache, openCodeCache } from "./code-cache.js";
import {
    createVueCodegen,
    fastVueIdentity,
    toolchainOf,
    VUE_TYPES_PLACEHOLDER,
    type VueCodegen,
    type VueToolchain,
    vueTypesPathFor,
    vueTypesRootOf,
} from "./codegen.js";

// A TypeScript content mapper (TypeScript 7.1's protocol: JSON-RPC over stdio, `schemas/contentmapper.schema.json` in the
// `typescript` package) for `.vue` files, started by the native checker for the tsconfig checker.ts writes. It returns
// the code vue-tsc would check and NO source map: the checker then says where in that code each error is, and
// positions.ts reads those with Volar's own map, which knows what the protocol's cannot say (a range that reports some
// codes and not others, a `@vue-expect-error` that counts what it swallowed).

const HEADER_END = "\r\n\r\n";
const INTERNAL_ERROR = -32603;
const METHOD_NOT_FOUND = -32601;

// The name this mapper's own errors would carry; it reports none.
const DIAGNOSTIC_SOURCE = "vue";
const PLACEHOLDER_REF = `/// <reference types="${VUE_TYPES_PLACEHOLDER}/`;

interface Project {
    readonly toolchain: VueToolchain;
    readonly tsconfigDir: string;
    readonly typesRoot: string;
    readonly identity: string;
    readonly cache: CodeCache;
    // Loaded lazily on the first cache miss: a warm check pays neither `require("typescript")` nor its ~75 MB RSS.
    codegen: VueCodegen | undefined;
}
const projects = new Map<string, Project>();

const openProject = (options: JsonValue | undefined): Project => {
    const toolchain = toolchainOf(options);
    if (toolchain === undefined) {
        throw new Error("this mapper's options name no Vue toolchain");
    }
    const fastId = fastVueIdentity(toolchain);
    const codegen = fastId === undefined ? createVueCodegen(toolchain) : undefined;
    const identity = fastId ?? codegen!.identity;
    return {
        toolchain,
        tsconfigDir: dirname(toolchain.tsconfig),
        typesRoot: vueTypesRootOf(toolchain.languageCore),
        identity,
        cache: openCodeCache(identity),
        codegen,
    };
};

const codeFor = (project: Project, fileName: string, content: string): CachedCode => {
    const cacheName = relative(project.tsconfigDir, fileName).replaceAll("\\", "/");
    const typesRef = `/// <reference types="${vueTypesPathFor(fileName, project.typesRoot)}/`;
    const cached = project.cache.get(cacheName, content);
    if (cached !== undefined) {
        return { text: cached.text.replaceAll(PLACEHOLDER_REF, typesRef), extension: cached.extension };
    }
    project.codegen ??= createVueCodegen(project.toolchain);
    const { text: code, extension } = project.codegen.generate(fileName, content);
    project.cache.put(cacheName, content, { text: code.replaceAll(typesRef, PLACEHOLDER_REF), extension });
    return { text: code, extension };
};

const text = (params: JsonValue | undefined, field: string): string => {
    const value = isObject(params) ? params[field] : undefined;
    if (typeof value !== "string") {
        throw new Error(`the checker sent no ${field}`);
    }
    return value;
};

const answer = (method: string, params: JsonValue | undefined): object | null | undefined => {
    switch (method) {
        case "initialize":
            return { positionEncoding: "utf-16", diagnosticSource: DIAGNOSTIC_SOURCE };
        case "openProject": {
            const project = openProject(isObject(params) ? params["options"] : undefined);
            projects.set(text(params, "projectHandle"), project);
            return { configIdentity: createHash("sha256").update(project.identity).digest("hex") };
        }
        case "transform": {
            const project = projects.get(text(params, "projectHandle"));
            if (project === undefined) {
                throw new Error("the checker asked about a project it did not open");
            }
            return codeFor(project, text(params, "fileName"), text(params, "content"));
        }
        case "closeProject": {
            const handle = text(params, "projectHandle");
            projects.get(handle)?.cache.close();
            projects.delete(handle);
            return null;
        }
        default:
            return undefined;
    }
};

const send = (message: object): void => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${String(body.length)}${HEADER_END}`), body]));
};

const handle = (raw: string): void => {
    const message = parseJsonOr(raw, undefined);
    if (!isObject(message) || typeof message["method"] !== "string") {
        return;
    }
    const id = message["id"] ?? null;
    try {
        const result = answer(message["method"], message["params"]);
        if (id !== null) {
            send(result === undefined ? { id, error: { code: METHOD_NOT_FOUND, message: `unknown method ${message["method"]}` } } : { id, result });
        }
    } catch (error) {
        send({ id, error: { code: INTERNAL_ERROR, message: errorMessage(error) } });
    }
};

let pending: Buffer = Buffer.alloc(0);
const readMessages = (): void => {
    for (;;) {
        const headerEnd = pending.indexOf(HEADER_END);
        if (headerEnd === -1) {
            return;
        }
        const length = Number(/content-length:\s*(\d+)/iu.exec(pending.subarray(0, headerEnd).toString("latin1"))?.[1] ?? Number.NaN);
        const start = headerEnd + HEADER_END.length;
        if (Number.isNaN(length)) {
            throw new Error("the checker sent a message without a length");
        }
        if (pending.length < start + length) {
            return;
        }
        const body = pending.subarray(start, start + length).toString("utf8");
        pending = pending.subarray(start + length);
        handle(body);
    }
};

// stdout is the protocol's: what a Vue plugin logs would corrupt it.
const { error: toStderr } = console;
Object.assign(console, { log: toStderr, info: toStderr, debug: toStderr });
process.stdin.on("data", (chunk: Buffer) => {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    readMessages();
});
