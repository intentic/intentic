import type { Account } from "./accounts.js";
import { type Action, actionFor, microsoftKind } from "./actions.js";
import { SignInError } from "./auth.js";
import { Graph, GraphError } from "./graph.js";
import { account, httpQueue, type MockAnswer } from "./testing.js";

// What a held action is on Microsoft 365: the Graph request it sends, the sign-in it stays bound to, and which failures
// reached nobody. Holding, approving and recording are the connectors' own (connector-runtime's outward-actions.ts).

const draft = {
    key: "microsoft365.mail.send" as const,
    path: "/me/sendMail?x=1",
    method: "POST" as const,
    body: { message: { subject: "Wniosek" } },
    summary: "Send",
    details: "To: someone",
    channel: "someone@example.org",
};

const kindOver = (answers: MockAnswer[]) => {
    const mock = httpQueue(answers);
    return { kind: microsoftKind((who) => new Graph(who, async () => "access", mock.http)), calls: mock.calls };
};

test("an action goes to Graph as it was proposed, an upload as the file's bytes", async () => {
    const { kind, calls } = kindOver([{ status: 202 }, { body: { id: "f", webUrl: "https://office.sharepoint.com/f" } }]);
    expect(kind.row(actionFor(account, draft))).toEqual({ id: "office", action: "mail.send", endpoint: "/me/sendMail", content: "To: someone", channel: "someone@example.org" });
    expect(kind.told(actionFor(account, draft), await kind.carryOut(actionFor(account, draft), account))).toBe("Microsoft accepted it");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual(draft.body);
    const upload: Action = { ...actionFor(account, draft), key: "microsoft365.files.upload", method: "PUT", path: "/me/drive/f/content", binary: true, body: Buffer.from("bytes").toString("base64") };
    expect(kind.told(upload, await kind.carryOut(upload, account))).toBe("https://office.sharepoint.com/f");
    // SAFETY: Graph.call sends an upload's bytes as they are.
    expect(Buffer.from(calls[1]!.init?.body as Uint8Array).toString()).toBe("bytes");
});

test("a card that signs in elsewhere or is read-only now carries out nothing held under it", () => {
    const { kind } = kindOver([]);
    const held = actionFor(account, draft);
    const now = (over: Partial<Account>): string | undefined => kind.refusal(held, { ...account, ...over });
    expect(now({ refreshToken: "rotated" })).toBeUndefined();
    expect(now({ tenantId: "another" })).toContain("signs in elsewhere");
    expect(now({ clientId: "another" })).toContain("signs in elsewhere");
    expect(now({ authority: "login.microsoftonline.us" })).toContain("signs in elsewhere");
    expect(now({ access: "read" })).toContain("read-only");
});

test("Graph refusing it or the sign-in failing reached nobody; a server failure may have gone through", () => {
    const { kind } = kindOver([]);
    expect(kind.reachedNothing(new SignInError("expired"))).toBe(true);
    expect(kind.reachedNothing(new GraphError(403))).toBe(true);
    expect(kind.reachedNothing(new GraphError(503))).toBe(false);
    expect(kind.reachedNothing(new Error("socket hang up"))).toBe(false);
});
