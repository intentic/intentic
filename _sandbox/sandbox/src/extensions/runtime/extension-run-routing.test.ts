import { EXTENSION_TOKEN_HEADER } from "@intentic/sandbox-contract/protocol/headers";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { type DroppedLine, extensionRunRouting, withoutRouting } from "./extension-run-routing.js";

// What POST /agent keeps of a turn's routing, by who sent it: an extension on its own loses every choice of model,
// provider and account, so its job's setup decides; the same request carrying a person's press, a press on a sandbox
// without sign-in, or no extension token at all is left as it came.

const lines: { readonly fields: DroppedLine; readonly message: string }[] = [];
const door = {
    extensionBackend: unstubbed<Services["extensionBackend"]>("extensionBackend", {
        verifyExtensionToken: (presented) => (presented === "tok-fix" ? { id: "acme.fix", permissions: ["POST /agent"] } : undefined),
    }),
    logger: { info: (fields: DroppedLine, message: string) => void lines.push({ fields, message }) },
};
afterEach(() => void lines.splice(0));

const headers =
    (values: Readonly<Record<string, string>>) =>
    (name: string): string | undefined =>
        values[name];

const TURN = {
    prompt: "fix the failing build",
    conversationId: "fix-1",
    job: "pipeline-fix",
    isolated: true,
    agent: "codex",
    model: "gpt-5.6",
    account: "work",
    accountPicked: true,
    harness: "codex",
    effort: "xhigh",
    thinking: true,
    fast: true,
    autoPicked: true,
} as const;

const ON_ITS_OWN = headers({ [EXTENSION_TOKEN_HEADER]: "tok-fix" });

test("an extension's own run loses every routing choice and keeps everything else, and one line says what went", () => {
    expect(extensionRunRouting(door, ON_ITS_OWN, { kind: "none" }, TURN)).toEqual({
        prompt: "fix the failing build",
        conversationId: "fix-1",
        job: "pipeline-fix",
        isolated: true,
    });
    expect(lines).toEqual([
        {
            fields: {
                extension: "acme.fix",
                dropped: ["agent", "model", "account", "accountPicked", "harness", "effort", "thinking", "fast", "autoPicked"],
                conversationId: "fix-1",
                job: "pipeline-fix",
            },
            message: expect.stringContaining("its job's setup decides"),
        },
    ]);
});

test("a run that named no routing is passed on with nothing logged", () => {
    const plain = { prompt: "fix it", conversationId: "fix-2", job: "pipeline-fix" };
    expect(extensionRunRouting(door, ON_ITS_OWN, { kind: "none" }, plain)).toEqual(plain);
    expect(lines).toEqual([]);
});

test("a person's press, or one on a sandbox without sign-in, keeps the pick they made", () => {
    const person = { kind: "person", caller: { email: "intern@example.com", tier: "collaborator", methods: ["google"] } } as const;
    expect(extensionRunRouting(door, ON_ITS_OWN, person, TURN)).toEqual(TURN);
    expect(extensionRunRouting(door, ON_ITS_OWN, { kind: "local" }, TURN)).toEqual(TURN);
    expect(lines).toEqual([]);
});

test("a request with no extension token, or one no extension holds, is not an extension's run", () => {
    expect(extensionRunRouting(door, headers({ authorization: "Bearer intern" }), { kind: "none" }, TURN)).toEqual(TURN);
    expect(extensionRunRouting(door, headers({ "x-intentic-panel": "panel-secret" }), { kind: "none" }, TURN)).toEqual(TURN);
    expect(extensionRunRouting(door, headers({ [EXTENSION_TOKEN_HEADER]: "tok-forged" }), { kind: "none" }, TURN)).toEqual(TURN);
    expect(lines).toEqual([]);
});

test("withoutRouting names only the fields the turn set", () => {
    expect(withoutRouting({ prompt: "go", model: "gpt-5.6", effort: undefined })).toEqual({ turn: { prompt: "go" }, dropped: ["model"] });
});
