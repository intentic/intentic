import { readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { endpointProvider, writeCodexConfig } from "./codex-config.js";

const written = async (translatorUrl: string) => {
    const home = join(await mkdtemp(join(tmpdir(), "codex-home-")), "codex");
    await writeCodexConfig(home, translatorUrl);
    return parse(await readFile(join(home, "config.toml"), "utf8"));
};
const PRIVACY = { check_for_update_on_startup: false, analytics: { enabled: false }, feedback: { enabled: false }, otel: { metrics_exporter: "none" } };

test("the home's config selects the translator where one is baked, no provider where none is, and turns telemetry off either way", async () => {
    expect(await written("http://127.0.0.1:8788/")).toEqual({
        ...PRIVACY,
        model_provider: "translator",
        model_providers: {
            translator: {
                name: "translator",
                base_url: "http://127.0.0.1:8788/v1",
                wire_api: "responses",
                env_key: "CODEX_API_KEY",
                // Load-bearing: the translator's inbound is plain POST SSE, so Codex must not attempt its WebSocket transport.
                supports_websockets: false,
            },
        },
    });
    expect(await written("")).toEqual(PRIVACY);
});

test("a hosted route on local timeouts lets its stream stay silent fifteen minutes; on a cloud API Codex keeps its own limit", () => {
    const hosted = { kind: "codex-endpoint", baseUrl: "http://127.0.0.1:8788", authToken: "t", hosted: { id: "intentic-endpoint-lab", path: "/v1" } } as const;
    expect(endpointProvider(hosted, "local").config?.["model_providers.intentic-endpoint-lab"]).toMatchObject({ stream_idle_timeout_ms: 900_000 });
    expect(endpointProvider(hosted, undefined).config?.["model_providers.intentic-endpoint-lab"]).not.toHaveProperty("stream_idle_timeout_ms");
});
