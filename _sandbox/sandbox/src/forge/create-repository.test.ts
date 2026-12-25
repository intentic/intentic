import { forgeClientFor } from "./client.js";
import { GITHUB, GITLAB, scriptedForge } from "./forge.testing.js";

// Where a published workspace's repository is made. A project access token once answered a bare 400
// {"namespace":["is not valid"]}: a bot user may create nothing in its own namespace, so GitLab's is chosen first.

const gitlab = async (script: Record<string, unknown>, owner?: string) => {
    const { fetchFn, calls } = scriptedForge(script);
    const url = await forgeClientFor("gitlab", fetchFn).createRepository(GITLAB.account, "ws", owner, () => {});
    return { url, created: calls.at(-1)?.body };
};

const PRIVATE = { name: "ws", path: "ws", visibility: "private" };
// GitLab spells clone URLs by its own external_url, which need not be the address the card's credential is for.
const createdAt = (path: string) => ({ path_with_namespace: path, http_url_to_repo: `http://gitlab.internal/${path}.git` });

test("gitlab creates in a person's own namespace, a bot's group, or the owner named, and clones from the card's own address", async () => {
    expect(await gitlab({ "GET /user": { bot: false }, "POST /projects": createdAt("artur/ws") })).toEqual({ url: "https://gitlab.example.com/artur/ws.git", created: PRIVATE });
    const groups = [
        { id: 12, full_path: "egnet/sub" },
        { id: 7, full_path: "egnet" },
    ];
    expect((await gitlab({ "GET /user": { bot: true }, "GET /groups?min_access_level=30": groups, "POST /projects": createdAt("egnet/ws") })).created).toEqual({ ...PRIVATE, namespace_id: 7 });
    expect((await gitlab({ "GET /namespaces/egnet%2Fteam": { id: 31, full_path: "egnet/team" }, "POST /projects": createdAt("egnet/team/ws") }, "egnet/team")).created).toEqual({ ...PRIVATE, namespace_id: 31 });
});

test("a gitlab token that may create nothing, or an owner it cannot see, is refused in words the owner can act on", async () => {
    const bot = { "GET /user": { bot: true }, "GET /groups?": [], "GET /projects?membership=true": [{ path_with_namespace: "egnet/dyspozytornia" }], "POST /projects": {} };
    await expect(gitlab(bot)).rejects.toThrow(/project access token.*egnet\/dyspozytornia.*paste its URL/su);
    await expect(gitlab({}, "nobody")).rejects.toThrow('no group or user "nobody"');
});

// A lookup that fails once stopped publishing; the owner is then taken for an organization, and the log says why.
test.each([
    ["the token's own login", { login: "acme" }, "POST /user/repos", 0],
    ["another login", { login: "someone" }, "POST /orgs/acme/repos", 0],
    ["a refusal", new Response("no", { status: 403 }), "POST /orgs/acme/repos", 1],
    ["no JSON", "<html>", "POST /orgs/acme/repos", 1],
    ["nothing", () => Promise.reject(new Error("ECONNRESET")), "POST /orgs/acme/repos", 1],
])("github, asked who the token is, answers %s", async (_case, user, created, warned) => {
    const { fetchFn, asks } = scriptedForge({ "GET /user": user, "POST /": { clone_url: "https://github.com/acme/ws.git" } });
    const warnings: string[] = [];
    expect(await forgeClientFor("github", fetchFn).createRepository(GITHUB.account, "ws", "acme", (_fields, message) => void warnings.push(message))).toBe("https://github.com/acme/ws.git");
    expect(asks()).toEqual(["GET /user", created]);
    expect(warnings).toHaveLength(warned);
});
