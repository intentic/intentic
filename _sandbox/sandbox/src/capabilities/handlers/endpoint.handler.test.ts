import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import { opt } from "../../opt.js";
import type { CapabilityCtx } from "../capability.js";
import { endpointHandler } from "./endpoint.handler.js";

// What the capability list tells the browser about a model endpoint's key: that there is one, and for a vendor's key the
// last four characters a provider's card names it by. Never the key, and nothing of a short one.

const echo = (apiKey?: string) =>
    endpointHandler.echo({ baseUrl: `https://api.anthropic.com`, protocol: `anthropic`, ...opt(`apiKey`, apiKey) }, new Map());

test("a vendor's key is named by its last four characters, and nothing more of it travels", () => {
    const key = `sk-ant-api03-${`x`.repeat(80)}a3f9`;
    const config = echo(key);
    expect(config).toMatchObject({ hasSecret: true, keyHint: `a3f9` });
    expect(JSON.stringify(config)).not.toContain(key.slice(0, -4));
});

test("a short key, the vault's own marker and no key are not hinted at", () => {
    expect(echo(`ollama`)).not.toHaveProperty(`keyHint`);
    expect(echo(VAULTED)).not.toHaveProperty(`keyHint`);
    expect(echo()).toEqual({ baseUrl: `https://api.anthropic.com`, protocol: `anthropic`, hasSecret: false });
});

// (2026-12-29) Extra headers were answered whole, a pasted Authorization with them, and so was a sign-in in the address.
test("extra headers are told of by name alone, and the address without the sign-in in it", () => {
    const config = { baseUrl: `https://acme:pwd-Rt6Yb1Nc8Xe3@llm.example.com/v1`, protocol: `openai` as const };
    const headers = `X-Tenant: acme\nAuthorization: Bearer hdr-Zk8Wq3Lm9Tn5\n# a note\nloose-Pq4Rs7Uv1Xy6: x`;
    const shown = { baseUrl: `https://llm.example.com/v1`, protocol: `openai`, hasSecret: false };
    expect(endpointHandler.echo({ ...config, headers }, new Map())).toEqual({ ...shown, hasHeaders: true, headerNames: `X-Tenant, Authorization` });
    // What stands before a colon can be the key itself, so only a plain name is one.
    expect(endpointHandler.echo({ ...config, headers: `loose-Pq4Rs7Uv1Xy6: x` }, new Map())).toEqual({ ...shown, hasHeaders: true });
    expect(endpointHandler.echo({ ...config, headers: `` }, new Map())).toEqual(shown);
});

// (2026-12-22) A server of decision models alone read as one with nothing loaded yet, for good.
describe("what a server serves", () => {
    const row = (id: string, produces?: string[]): Model => ({ id, label: id, ...opt("produces", produces) });
    const ctx = (models: Model[], others?: Model[]) =>
        unstubbed<CapabilityCtx>("ctx", {
            endpointModels: { models: async () => ({ models, ...opt("others", others), default: models[0]?.id ?? "" }), voices: async () => [], forget: async () => {} },
        });
    const config = { baseUrl: "http://localhost:8000/v1", protocol: "openai" as const };

    test.each([
        ["chat models", ctx([row("a"), row("b")]), { state: "active" as const, detail: "2 models" }],
        ["both", ctx([row("a")], [row("d1", ["decisions"]), row("tts", ["speech"])]), { state: "active" as const, detail: "1 model, 1 for decisions" }],
        ["decision models alone", ctx([], [row("d1", ["decisions"])]), { state: "active" as const, detail: "1 for decisions" }],
        ["nothing this sandbox asks anything", ctx([], [row("tts", ["speech"])]), { state: "pending" as const, detail: "no models yet" }],
        ["nothing", ctx([]), { state: "pending" as const, detail: "no models yet" }],
    ])("%s", async (_what, serving, status) => {
        expect(await endpointHandler.status(serving, "box", config)).toEqual(status);
    });
});
