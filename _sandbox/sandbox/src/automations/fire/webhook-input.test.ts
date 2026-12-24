import { webhookInput } from "./webhook-input.js";

const GITHUB = { kind: "event", signature: { scheme: "github", secret: "HOOK" } } as const;
const user = (id: number, login: string, type = "User") => ({ id, login, type });
const repo = { id: 1, full_name: "acme/web" };
const opened = (over: object = {}, sender = user(66, "mallory")) =>
    JSON.stringify({ action: "opened", sender, repository: repo, issue: { title: "Buy links", html_url: "https://github.com/acme/web/issues/9", user: user(66, "mallory"), author_association: "NONE", ...over } });
const read = (trigger: Parameters<typeof webhookInput>[1], body: string) => webhookInput({ id: "hook" }, trigger, body, "delivery-1", 5);

test("a call GitHub signed came in as its author's account number, in its repository", () => {
    expect(read(GITHUB, opened())).toMatchObject({
        source: "webhook",
        title: "Buy links",
        url: "https://github.com/acme/web/issues/9",
        parameters: [
            { name: "github.account", value: "66", shown: "mallory", size: "one" },
            { name: "github.repository", value: "acme/web", size: "place" },
        ],
    });
    expect(read(GITHUB, opened())?.parameters[0]?.trusted).toBeUndefined();
});

test("whoever writes to the repository, and a bot GitHub runs, is trusted", () => {
    expect(read(GITHUB, opened({ author_association: "MEMBER" }))?.parameters[0]?.trusted).toEqual(expect.any(String));
    expect(read(GITHUB, opened({ user: user(5, "dependabot[bot]", "Bot") }, user(5, "dependabot[bot]", "Bot")))?.parameters[0]?.trusted).toEqual(expect.any(String));
});

test("a pull request from a fork also came in as the fork's owner; one on the repository's own branch is by somebody who writes there", () => {
    const pull = (head: object) => JSON.stringify({ sender: user(66, "mallory"), repository: repo, pull_request: { title: "P", user: user(66, "mallory"), author_association: "NONE", head } });
    expect(read(GITHUB, pull({ repo: { id: 2, owner: user(77, "farm") } }))?.parameters.map(({ name, value }) => `${name}=${value}`)).toEqual(["github.account=66", "github.fork-owner=77", "github.repository=acme/web"]);
    expect(read(GITHUB, pull({ repo: { id: 1, owner: user(1, "acme") } }))?.parameters).toMatchObject([{ value: "66", trusted: expect.any(String) }, { name: "github.repository" }]);
});

test("any other service's call names its sender where the automation says to look, as a value of that webhook alone", () => {
    const trigger = { kind: "event", sender: "ticket.requester.id" } as const;
    expect(read(trigger, JSON.stringify({ ticket: { requester: { id: 42 } } }))?.parameters).toEqual([
        { name: "webhook.sender", value: "hook:42", what: "Sender on the webhook hook", shown: "42", size: "one" },
    ]);
});

test("a call that names nobody is no input: no sender, a missing path, a body that is not JSON", () => {
    expect(read({ kind: "event" }, opened())).toBeUndefined();
    expect(read({ kind: "event", sender: "a.b" }, "{}")).toBeUndefined();
    expect(read({ kind: "event", sender: "a.b" }, "plain text")).toBeUndefined();
    // Only what the signature vouches for is read as GitHub's: another scheme may carry a body anybody wrote.
    expect(read({ kind: "event", signature: { scheme: "stripe", secret: "S" } }, opened())).toBeUndefined();
});
