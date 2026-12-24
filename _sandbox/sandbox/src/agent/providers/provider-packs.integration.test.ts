import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { codexConnected } from "../../runtimes/codex/codex-provider.js";
import type { Services } from "../../composition.js";
import { fileCursorStore } from "../../runtimes/cursor/accounts/cursor-credentials.js";
import { createLogger } from "../../logger.js";
import { packFragment } from "../../image/packs.js";
import { providerPackFragments } from "./provider-packs.js";
import { PROVIDER_MODULES } from "../../runtimes/runtime-table.js";

/* The provider-side fragment source: a pack rides the overlay exactly when its provider is CONNECTED. */

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

const services = (openaiApiKey: string, xai: boolean, authRoot: string): Services =>
    unstubbed<Services>("services", {
        // The real module list: which packs a connected provider wants is each module's own answer.
        providerModules: PROVIDER_MODULES,
        config: unstubbed<Services["config"]>("config", { openaiApiKey }),
        authRoot,
        openCode: unstubbed<Services["openCode"]>("openCode", { connected: async () => xai }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
    });

const emptyAuth = (): string => mkdtempSync(join(tmpdir(), "provider-packs-"));

const packsOf = async (...names: readonly string[]) => (await Promise.all(names.map((name) => packFragment(name)))).filter((fragment) => fragment !== undefined);

test("a provider's own sign-in wants its own pack, and only it", async () => {
    expect(await providerPackFragments(services("", false, emptyAuth()))).toEqual([]);
    expect(await providerPackFragments(services("sk-test", false, emptyAuth()))).toEqual(await packsOf("codex"));
    expect(await providerPackFragments(services("", true, emptyAuth()))).toEqual(await packsOf("opencode"));
});

test("a Cursor sign-in wants the Cursor pack; its model cache is not mistaken for an account", async () => {
    const authRoot = emptyAuth();
    mkdirSync(join(authRoot, "cursor"), { recursive: true });
    writeFileSync(join(authRoot, "cursor", "models.json"), JSON.stringify({ models: [{ id: "auto" }] }));
    expect(await providerPackFragments(services("", false, authRoot))).toEqual([]);
    await fileCursorStore(join(authRoot, "cursor"), logger).write({ id: "account", apiKey: "cursor-test", connectedAt: 1 });
    expect(await providerPackFragments(services("", false, authRoot))).toEqual(await packsOf("cursor"));
});

// One subscription on disk answers twice: the translator has something to serve (its pack), and a codex-type
// subscription is how a Codex turn is served (that pack too): the file is the truth, no proxy asked.
test("a codex subscription in the translator's auth dir wants the codex AND translator packs", async () => {
    const authRoot = emptyAuth();
    mkdirSync(join(authRoot, "cliproxy"), { recursive: true });
    writeFileSync(join(authRoot, "cliproxy", "codex-user.json"), JSON.stringify({ type: "codex" }));
    const svc = services("", false, authRoot);
    expect(await codexConnected(svc)).toBe(true);
    expect(await providerPackFragments(svc)).toEqual(await packsOf("codex", "translator"));
});

// A half-written auth file (a login still polling) is not a connection, and must not crash the compose.
test("an unparseable auth file counts as no subscription", async () => {
    const authRoot = emptyAuth();
    mkdirSync(join(authRoot, "cliproxy"), { recursive: true });
    writeFileSync(join(authRoot, "cliproxy", "codex-user.json"), "{half a jso");
    expect(await providerPackFragments(services("", false, authRoot))).toEqual([]);
});
