import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { findHostServers } from "./host-servers.js";

// The hosting computer as the container sees it: each port answers its own body, the rest refuse.
const host = (answers: Readonly<Record<string, unknown>>) =>
    (async (url: string) => {
        const body = answers[new URL(url).port];
        if (body === undefined) {
            throw new TypeError("fetch failed: connect ECONNREFUSED");
        }
        return Response.json(body);
    }) as unknown as typeof fetch;

test("lists the ports that answer with a model list, an empty one included, and names the connection already pointing at one", async () => {
    const ollama: Capability = { id: "mine", kind: "endpoint", config: { baseUrl: "http://HOST.docker.internal:11434/", protocol: "openai" } };
    const found = await findHostServers([ollama], host({ "11434": { data: [{ id: "qwen3:32b" }] }, "1234": { data: [] }, "8000": "<html>my app</html>" }));
    expect(found).toEqual([
        { kind: "ollama", label: "Ollama", baseUrl: "http://host.docker.internal:11434/v1", models: ["qwen3:32b"], capability: "mine" },
        { kind: "lmstudio", label: "LM Studio", baseUrl: "http://host.docker.internal:1234/v1", models: [] },
    ]);
});
