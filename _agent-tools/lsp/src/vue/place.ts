#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { text } from "node:stream/consumers";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { isObject } from "../json-object.js";
import type { Diagnostic } from "../report.js";
import { createVueCodegen, toolchainOf } from "./codegen.js";
import { inComponent } from "./positions.js";

// positions.ts in a process of its own, started by checker.ts when a check found errors in components: it loads the
// JavaScript TypeScript, about a second and a few hundred megabytes, and who asks may be the sandbox's daemon. Reads
// `{ vue, diagnostics }` from stdin, every diagnostic a component's, and prints those vue-tsc would report, moved.

const request = parseJsonOr(await text(process.stdin), undefined);
const vue = toolchainOf(isObject(request) ? request["vue"] : undefined);
const found: JsonValue | undefined = isObject(request) ? request["diagnostics"] : undefined;
if (vue === undefined || !Array.isArray(found)) {
    throw new Error("place.ts reads { vue, diagnostics } from stdin");
}
const components = new Map<string, Diagnostic[]>();
// SAFETY: checker.ts of the same build wrote them from its own Diagnostic[].
for (const diagnostic of found as unknown as readonly Diagnostic[]) {
    const list = components.get(diagnostic.file);
    if (list === undefined) {
        components.set(diagnostic.file, [diagnostic]);
    } else {
        list.push(diagnostic);
    }
}
const codegen = createVueCodegen(vue);
process.stdout.write(
    JSON.stringify([...components].flatMap(([file, diagnostics]) => inComponent(codegen, file, readFileSync(file, "utf8"), diagnostics))),
);
