import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { SandboxDefinitionSchema } from "@intentic/sandbox-contract/state/definition";
import { withoutTokens } from "./definition-tokens.js";

// Every shape of address and header a token can hide in, and the ones that must pass untouched. Tokens are invented.

const remoteOf = (remote: string): string | undefined =>
    withoutTokens(SandboxDefinitionSchema.parse({ schemaVersion: 1, repositories: [{ id: "app", remote }] })).definition.repositories[0]?.remote;

test.each([
    "https://github.com/acme/app.git",
    "HTTPS://GitHub.com/acme/app",
    "git@github.com:acme/app.git",
    "ssh://git@github.com:22/acme/app.git",
    "/srv/git/app.git",
    "file:///srv/git/app.git",
    "https://mcp.example.com/mcp?project_ref=abcdefghijklmnopqrst&read_only=true&keywords=a,b",
    "https://llm.example.com/v1?api-version=2024-10-01-preview",
    "https://app.example.com/#/login",
])("an address without a credential is kept byte for byte: %s", (address) => {
    expect(remoteOf(address)).toBe(address);
});

test.each([
    ["https://user:tok@host.example/repo.git", "https://host.example/repo.git"],
    ["https://tok@host.example/repo.git", "https://host.example/repo.git"],
    ["https://user:p%40ss@host.example:8443/repo.git", "https://host.example:8443/repo.git"],
    ["https://user:tok@host.example:port/repo.git", "https://host.example:port/repo.git"],
    ["ssh://git:tok@host.example/repo.git", "ssh://git@host.example/repo.git"],
    ["https://host.example/mcp?token=tok&a=b,c", "https://host.example/mcp?a=b,c"],
    ["https://host.example/mcp?id=a1b2c3d4e5f6a7b8c9", "https://host.example/mcp"],
    ["https://host.example/mcp?a1b2c3d4e5f6a7b8c9", "https://host.example/mcp"],
    ["https://host.example/mcp#access_token=tok", "https://host.example/mcp"],
])("the credential inside %s goes and the rest stays", (address, bare) => {
    expect(remoteOf(address)).toBe(bare);
});

test.each<[string, string | undefined, RegExp | undefined]>([
    ["User-Agent: acme\n\nHTTP-Referer: https://acme.example", "User-Agent: acme\n\nHTTP-Referer: https://acme.example", undefined],
    ["X-Tenant: acme", undefined, /extra headers X-Tenant,/],
    ["HTTP-Referer: https://me:tok@acme.example\nX-Title: Acme", "X-Title: Acme", /extra headers HTTP-Referer,/],
    ["tok123: x", undefined, /lines of its extra headers,/],
])("extra headers %j travel as %j", (headers, kept, said) => {
    const endpoint = { id: "gw", kind: "endpoint", config: { baseUrl: "https://llm.example.com/v1", protocol: "openai", headers } } as Capability;
    const { definition, omitted } = withoutTokens(SandboxDefinitionSchema.parse({ schemaVersion: 1, capabilities: [endpoint] }));
    expect(definition.capabilities[0]?.config).toEqual({ baseUrl: "https://llm.example.com/v1", protocol: "openai", ...(kept === undefined ? {} : { headers: kept }) });
    expect(omitted.map((entry) => entry.detail)).toEqual(said === undefined ? [] : [expect.stringMatching(said)]);
    expect(JSON.stringify(omitted)).not.toContain("tok");
});
