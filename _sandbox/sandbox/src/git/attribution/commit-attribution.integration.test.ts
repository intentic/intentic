import type { CommitAttribution, GitPerson } from "@intentic/sandbox-contract/schemas/settings";
import type { GitCommit } from "@intentic/sandbox-contract/schemas/git/git-history";
import { unstubbed } from "@intentic/testing";
import { connectedAccountIdentity } from "../../capabilities/cli/git-access.js";
import type { Services } from "../../composition.js";
import { AGENT_COMMIT_EMAIL, AGENT_COMMIT_NAME } from "../../git-identity.js";
import { commitIndex } from "../changes/changes-index.js";
import { newRepo, sh, tempDir, write } from "../git.testing.js";
import { agentCommitEnv, attributionFor, commitIdentityState, memberCommitIdentities, memberOfCaller, memberOfConversation, withRequester } from "./commit-attribution.js";
import { commitAsPanel } from "./panel-commit.js";

const ADA: GitPerson = { name: "Ada Lovelace", email: "42+ada@users.noreply.github.com" };
const BOB: GitPerson = { name: "Bob", email: "bob@example.com" };
const INTENTIC = "intentic <agent@intentic.dev>";

// A sandbox people sign in to, whose settings name people as `policy` says, with conversation c1 owned by ada, who set
// her commit identity, and a.txt and c.txt landed by c1 and c9.
// SAFETY: attribution reads only `commitAttribution` from the settings, whether `auth` is there (not what it holds), and
// only `social.owner` from a registry entry, so the rest of each shape is never read.
const sandbox = async (policy: CommitAttribution, over: Partial<Services> = {}): Promise<Services> => {
    const services = unstubbed<Services>("services", {
        config: unstubbed<Services["config"]>("config", { historyRoot: await tempDir() }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ commitAttribution: policy }) as never }),
        auth: {} as Services["auth"],
        ownerEmail: async () => "Ada@example.com",
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id) => (id === "c1" ? ({ social: { owner: { email: "ada@example.com", name: "Ada", since: 1 }, reactions: [] } } as never) : undefined),
        }),
        agentOrigins: unstubbed<Services["agentOrigins"]>("agentOrigins", { forRepo: async () => ({ "a.txt": ["c1"], "c.txt": ["c9"] }) }),
        git: unstubbed<Services["git"]>("git", { commitIndex }),
        ...over,
    });
    await memberCommitIdentities(services).set("ada@example.com", ADA);
    return services;
};

// The panel's commit of a.txt and b.txt, pressed by `member`, with c.txt left unstaged beside them.
const pressed = async (services: Services, member: string | undefined): Promise<string> => {
    const dir = await newRepo(await tempDir());
    await write(dir, { "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n" });
    await sh(dir, "add", "a.txt", "b.txt");
    expect(await commitAsPanel(services, { repo: "root", dir, message: "feat: a", member }, "skip")).toBe(true);
    return sh(dir, "log", "-1", "--format=%an <%ae> | %cn <%ce>%n%B");
};

test("a commit names the signed-in caller, whoever answers for a conversation, or nobody", async () => {
    const services = await sandbox("person");
    expect(memberOfCaller(services, { email: "Ada@Example.com" })).toBe("ada@example.com");
    expect(memberOfConversation(services, "c1")).toBe("ada@example.com");
    // A program holding a token, a conversation nobody owns, and no conversation.
    expect(memberOfCaller(services, undefined)).toBeUndefined();
    expect(memberOfConversation(services, "c2")).toBeUndefined();
    expect(memberOfConversation(services, undefined)).toBeUndefined();
    // Anyone on a sandbox nobody signs in to is its one person.
    expect(memberOfCaller(await sandbox("person", { auth: undefined }), undefined)).toBe("");
});

// c1 landed a.txt; c9's c.txt is not in the commit, so it is not named.
test.each([
    ["person", `${ADA.name} <${ADA.email}> | ${INTENTIC}\nfeat: a\n\nConversation-Id: c1`],
    ["trailer", `${INTENTIC} | ${INTENTIC}\nfeat: a\n\nConversation-Id: c1\nCo-authored-by: ${ADA.name} <${ADA.email}>`],
    ["intentic", `${INTENTIC} | ${INTENTIC}\nfeat: a\n\nConversation-Id: c1`],
] as const)("under `%s` a panel commit names its person so, and every conversation whose landed work it takes", async (policy, commit) => {
    expect(await pressed(await sandbox(policy), "ada@example.com")).toBe(commit);
});

test("a panel commit whose origins cannot be read still goes in, and one by a person with no identity of their own names nobody", async () => {
    const unreadable = unstubbed<Services["agentOrigins"]>("agentOrigins", { forRepo: () => Promise.reject(new Error("unreadable")) });
    expect(await pressed(await sandbox("person", { agentOrigins: unreadable }), "bob@example.com")).toBe(`${INTENTIC} | ${INTENTIC}\nfeat: a`);
});

test("a forgotten identity names nobody again, and another member's stays", async () => {
    const services = await sandbox("person");
    const people = memberCommitIdentities(services);
    await people.set("bob@example.com", BOB);
    await people.set("ada@example.com", undefined);
    expect((await attributionFor(services, "ada@example.com")).signer.author).toBeUndefined();
    expect((await attributionFor(services, "bob@example.com")).signer.author).toEqual(BOB);
});

test("an agent's own commits sign as the person it works for only under `person`, and as the agent otherwise", async () => {
    const services = await sandbox("person");
    const agent = { [AGENT_COMMIT_NAME]: "intentic", [AGENT_COMMIT_EMAIL]: "agent@intentic.dev" };
    expect(await agentCommitEnv(services, "person", "c1")).toEqual({ [AGENT_COMMIT_NAME]: ADA.name, [AGENT_COMMIT_EMAIL]: ADA.email });
    expect(await agentCommitEnv(services, "trailer", "c1")).toEqual(agent);
    expect(await agentCommitEnv(services, "person", "c2")).toEqual(agent);
});

test("the connected account's identity is offered to the owner alone, until they set their own", async () => {
    const services = await sandbox("trailer");
    const suggest = async (): Promise<GitPerson> => BOB;
    expect(await commitIdentityState(services, "ada@example.com", suggest)).toEqual({ identity: ADA, attribution: "trailer" });
    await memberCommitIdentities(services).set("ada@example.com", undefined);
    expect(await commitIdentityState(services, "ada@example.com", suggest)).toEqual({ suggested: BOB, attribution: "trailer" });
    expect(await commitIdentityState(services, "bob@example.com", suggest)).toEqual({ attribution: "trailer" });
});

test("the suggestion is the first git-access connection whose account answers", async () => {
    const github = { id: "github", kind: "cli", config: { provider: "github", token: "ghp_x", git: "on" } } as const;
    const offline = { id: "gitlab", kind: "cli", config: { provider: "gitlab", token: "gl", url: "https://gitlab.example", git: "on" } } as const;
    const noGit = { id: "github-2", kind: "cli", config: { provider: "github", token: "ghp_y", git: "off" } } as const;
    const asked: string[] = [];
    // SAFETY: the lookup reads only `kind` and the cli config's provider, token, url and git switch.
    const identity = await connectedAccountIdentity([noGit, offline, github] as never, {
        accountIdentity: async (host) => {
            asked.push(host.host);
            return host.provider === "github" ? ADA : undefined;
        },
    });
    expect(identity).toEqual(ADA);
    expect(asked).toEqual(["gitlab.example", "github.com"]);
});

test("a history row names who the work was for from the commit's last Conversation-Id", async () => {
    const services = await sandbox("intentic");
    const row = (body: string): GitCommit => ({ sha: "a", short: "a", parents: [], subject: "feat: a", body, author: "intentic", email: "agent@intentic.dev", at: 0, refs: [], head: false });
    expect(withRequester(services, row("Conversation-Id: gone\nTest-Note: x\nConversation-Id: c1")).requestedBy).toEqual({ conversation: "c1", name: "Ada", email: "ada@example.com" });
    // A conversation the registry no longer knows still says which one it was.
    expect(withRequester(services, row("Conversation-Id: gone")).requestedBy).toEqual({ conversation: "gone" });
    expect(withRequester(services, row("no trailer here")).requestedBy).toBeUndefined();
});
