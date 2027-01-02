import { randomBytes } from "node:crypto";
import { rawRouteUrl } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { TranslatorCatalogSchema } from "@intentic/sandbox-contract/schemas/providers/translator-catalog";
import type { Logger } from "pino";
import { tokenEquals } from "../../auth/token-equals.js";
import { readBoundedJson } from "../../http/bounded-body.js";

// CLIProxyAPI v8's general catalog sources, in its own order (internal/registry/model_updater.go). The translator
// asks on startup and every three hours. A checked-in copy would freeze every other provider at the date of our fix.
const SOURCES = ["https://raw.githubusercontent.com/router-for-me/models/refs/heads/main/models.json", "https://models.router-for.me/models.json"];
// Both attempts must fit the translator's 30s GET. Its reader accepts at most 8 MiB.
const ATTEMPT_MS = 10_000;
const MAX_BYTES = 8 << 20;

// Kimi Code already serves k3.2-flash. The translator strips "kimi-" on the way out, but needs the entry to
// register the model on each credential first. Remove this addition once router-for-me/models#123 ships.
const FLASH = {
    id: "kimi-k3.2-flash",
    object: "model",
    created: 1_797_897_600,
    owned_by: "moonshot",
    type: "kimi",
    display_name: "Kimi K3.2 Flash",
    context_length: 1_048_576,
    max_completion_tokens: 65_536,
    thinking: { zero_allowed: false, levels: ["low", "high", "max"] },
    supportedInputModalities: ["text", "image", "video"],
    supportedOutputModalities: ["text"],
};

// The translator takes only a URL. Use a separate ticket for this read, never either of its API keys.
const ticket = randomBytes(32).toString("base64url");
export const translatorCatalogUrl = (port: number): string =>
    `http://127.0.0.1:${port}${rawRouteUrl("GET /translator-catalog/{ticket}", { ticket })}`;

export const translatorCatalogSource = async (presented: string, signal: AbortSignal, logger: Pick<Logger, "warn">): Promise<Response> => {
    if (!tokenEquals(presented, ticket)) {
        return new Response(null, { status: 404 });
    }
    const failures: string[] = [];
    for (const url of SOURCES) {
        if (signal.aborted) {
            return new Response(null, { status: 499 });
        }
        try {
            const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(ATTEMPT_MS)]), redirect: "error" });
            if (response.status !== 200) {
                failures.push(`HTTP ${response.status}`);
                await response.body?.cancel();
                continue;
            }
            const read = await readBoundedJson(response, MAX_BYTES);
            if (read.kind !== "ok") {
                failures.push(read.kind);
                continue;
            }
            const parsed = TranslatorCatalogSchema.safeParse(read.value);
            if (!parsed.success) {
                failures.push(`invalid catalog at ${parsed.error.issues[0]?.path.join(".") || "root"}`);
                continue;
            }
            const catalog = parsed.data;
            if (!catalog.kimi.some(({ id }) => id.trim().toLowerCase() === FLASH.id)) {
                catalog.kimi.push(FLASH);
            }
            return Response.json(catalog);
        } catch {
            failures.push("unreachable or interrupted");
        }
    }
    // On a failed refresh CLIProxyAPI keeps the last valid catalog, initially the one embedded in this binary.
    logger.warn({ failures }, "translator: neither model catalog source was usable, keeping the previous catalog");
    return new Response(null, { status: 502 });
};
