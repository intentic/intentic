import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomicSync } from "@intentic/base/fs";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { cacheRoot, dropStale } from "../cache-root.js";
import { isObject } from "../json-object.js";
import type { Diagnostic } from "../report.js";

// Caches `vue/place.ts`'s placement and Volar suppression verdicts per (component content, raw checker diagnostics).
// On a clean `_editor/web` check, `bun check` emits ~183 Volar-suppressed errors across 68 `.vue` files; caching those
// per-file verdicts avoids spawning `vue/place.ts`, loading `typescript`, and regenerating 68 components on every run.

const MAX_ENTRIES = 2_000;

export type PlacedDiagnostic = Omit<Diagnostic, "file">;

export interface PlaceCache {
    readonly get: (key: string) => readonly PlacedDiagnostic[] | undefined;
    readonly put: (key: string, diagnostics: readonly PlacedDiagnostic[]) => void;
    readonly save: () => void;
}

const hashOf = (...parts: readonly (string | Buffer)[]): string => {
    const sum = createHash("sha256");
    for (const part of parts) {
        sum.update(`${String(part.length)}:`).update(part);
    }
    return sum.digest("base64url");
};

const isPlaced = (value: JsonValue | undefined): value is PlacedDiagnostic =>
    isObject(value) &&
    typeof value["line"] === "number" &&
    typeof value["column"] === "number" &&
    typeof value["category"] === "string" &&
    typeof value["code"] === "number" &&
    typeof value["message"] === "string";

export const placeCacheKey = (content: Buffer, diagnostics: readonly Diagnostic[]): string =>
    hashOf(content, JSON.stringify(diagnostics.map((d) => [d.line, d.column, d.category, d.code, d.message])));

export const openPlaceCache = (identity: string, root = cacheRoot()): PlaceCache => {
    const dir = join(root, "vue-place");
    const path = join(dir, `${hashOf(identity)}.json`);
    dropStale(dir);
    const entries = new Map<string, readonly PlacedDiagnostic[]>();
    try {
        const parsed = parseJsonOr(readFileSync(path, "utf8"), undefined);
        if (isObject(parsed)) {
            for (const [key, value] of Object.entries(parsed)) {
                if (Array.isArray(value) && value.every((item) => isPlaced(item))) {
                    entries.set(key, value);
                }
            }
        }
    } catch {
        // no cache yet or damaged: misses populate it afresh
    }
    let dirty = false;
    return {
        get: (key) => {
            const hit = entries.get(key);
            if (hit !== undefined) {
                // Touch recency so eviction drops stale files first.
                entries.delete(key);
                entries.set(key, hit);
            }
            return hit;
        },
        put: (key, diagnostics) => {
            entries.delete(key);
            entries.set(key, diagnostics);
            while (entries.size > MAX_ENTRIES) {
                const oldest = entries.keys().next().value;
                if (oldest === undefined) {
                    break;
                }
                entries.delete(oldest);
            }
            dirty = true;
        },
        save: () => {
            if (!dirty) {
                return;
            }
            try {
                mkdirSync(dir, { recursive: true });
                writeFileAtomicSync(path, JSON.stringify(Object.fromEntries(entries)));
                dirty = false;
            } catch {
                // unwritable cache only loses the speedup
            }
        },
    };
};
