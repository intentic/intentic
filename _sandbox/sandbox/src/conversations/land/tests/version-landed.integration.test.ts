import { WORKSPACE_ROOT } from "@intentic/constants";
import type { HomeCommit, LandedMessage, SessionOwner } from "@intentic/sandbox-contract/schemas/agents";
import type { CommitAttribution, Rule } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { memberCommitIdentities } from "../../../git/attribution/commit-attribution.js";
import * as changesOriginal from "../../../git/changes/changes.js";
import { committableSubject } from "../../../git/ops/commit-message.js";
import { AGENT_GIT_AUTHOR, type CommitSigner } from "../../../git-identity.js";
import { opt } from "../../../opt.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { settleLanding, settleLandingInBackground, versionCommitsSettled, versionRuleOf } from "../version-landed.js";
import { logger, tempDir } from "./land-workspace.testing.js";

const describeLanding = jest.fn<() => Promise<void>>();
jest.doMock("../message/landed-subject.js", () => ({ describeLanding: () => describeLanding(), conversationTrailers: async () => ({ testNote: "prose became structure" }) }));
// What each commit took, and what stands in for git making it.
const commits: { paths: readonly string[]; message: string; signer: CommitSigner }[] = [];
let commit: () => Promise<boolean> = async () => true;
jest.doMock("../../../git/changes/changes-index.js", () => ({
    commitOnly: (_dir: string, paths: readonly string[], message: string, signer: CommitSigner) => {
        commits.push({ paths, message, signer });
        return commit();
    },
}));
const HEAD = "f".repeat(40);
jest.doMock("../../../git/changes/changes.js", () => ({ ...changesOriginal, headSha: async () => HEAD }));

const VERSION: Rule = { id: "auto-version", label: "Version lands", enabled: true, moment: "agent.landed", action: { kind: "builtin", name: "version-landed" } };
const FIX: LandedMessage = { subject: "fix: cascading markers" };

const servicesWith = async ({
    rules = [VERSION],
    title = "Recent commits",
    claim = async () => ["a.ts"],
    ...over
}: {
    rules?: Rule[];
    message?: LandedMessage;
    title?: string;
    home?: true;
    owner?: SessionOwner;
    attribution?: CommitAttribution;
    filed?: HomeCommit[];
    claim?: (locked: boolean) => Promise<string[]>;
} = {}): Promise<Services> => {
    let locked = false;
    return unstubbed<Services>("services", {
        config: unstubbed<Services["config"]>("config", { historyRoot: await tempDir() }),
        events: unstubbed<Services["events"]>("events", { publish: () => undefined }),
        // SAFETY: attribution asks only whether `auth` is there, never what it holds.
        auth: {} as Services["auth"],
        // SAFETY: a land reads only `rules` and `commitAttribution` from the settings.
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ rules, commitAttribution: over.attribution ?? "trailer" }) as never }),
        agents: unstubbed<Services["agents"]>("agents", {
            entry: () =>
                isolatedAgent([{ repo: "root", base: "a".repeat(40) }], {
                    identity: opt("home", over.home),
                    social: { title: { text: title, source: "derived" }, reactions: [], ...opt("owner", over.owner) },
                    landing: opt("message", over.message),
                }),
            recordHomeCommit: async (_id, filed) => void over.filed?.push(filed),
        }),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", {
            mainDir: () => WORKSPACE_ROOT,
            withRepoLock: async (_repo, run) => {
                locked = true;
                return run();
            },
        }),
        agentOrigins: unstubbed<Services["agentOrigins"]>("agentOrigins", {
            forRepo: async () => ({ ...Object.fromEntries((await claim(locked)).map((path) => [path, ["c1"]])), "unrelated.ts": ["c2"] }),
        }),
        ruleFirings: unstubbed<Services["ruleFirings"]>("ruleFirings", { stamp: async () => undefined }),
        logger,
    });
};

beforeEach(() => {
    describeLanding.mockReset();
    describeLanding.mockResolvedValue(undefined);
    commits.length = 0;
    commit = async () => true;
});

test("the version rule stands only as the versioner built-in at the landed moment, switched on", () => {
    expect(versionRuleOf([VERSION])?.id).toBe("auto-version");
    expect(versionRuleOf([{ ...VERSION, moment: "turn.ending" }])).toBeUndefined();
    expect(versionRuleOf([{ ...VERSION, enabled: false }])).toBeUndefined();
});

// The subject 50eb6b7d6 landed under, 701 files: whatever path put it on the landing, it is not written.
const NARRATED = "Checking key diff hunks to confirm the main architectural changes.";
const claim = async () => ["_sandbox/sandbox/src/a.ts", "_sandbox/sandbox/src/b.ts", "_sandbox/sandbox/README.md"];

// CI's push check reads a weakened test's declaration off the commit, and release tooling majors on the `!`.
test.each<{ says: string; land: Parameters<typeof servicesWith>[0]; message: string }>([
    { says: "a drafted land, under its subject and trailers", land: { message: { ...FIX, testNote: "rows became a table" } }, message: "fix: cascading markers\n\nTest-Note: rows became a table" },
    { says: "one whose draft failed, under its title and the conversation's own trailers", land: {}, message: "Agent: Recent commits\n\nTest-Note: prose became structure" },
    { says: "a narrated subject, under one built from the change", land: { message: { subject: NARRATED, breaking: "The wire drops rows." }, claim }, message: "chore(sandbox)!: update 3 files\n\nBreaking-Note: The wire drops rows." },
    { says: "a narrated title, under one built from the change", land: { title: NARRATED, claim }, message: "chore(sandbox): update 3 files\n\nTest-Note: prose became structure" },
])("commits $says", async ({ land, message }) => {
    if (land?.message === undefined) {
        describeLanding.mockRejectedValue(new Error("every model set for this job names an account this sandbox no longer has"));
    }
    await settleLanding(await servicesWith(land), "c1");
    expect(commits.map((made) => made.message)).toEqual([`${message}\nConversation-Id: c1`]);
});

test("a commit's subject names one file or one area, and no scope where the change spans several or sits at the root", () => {
    const built = (...paths: string[]): string => committableSubject("", paths);
    expect([built("package.json"), built("docs/architecture/repo.md"), built("_editor/web/src/a.vue", "_editor/web/b.ts"), built("_sandbox/sandbox/a.ts", "_editor/web/b.ts")]).toEqual([
        "chore: update package.json",
        "chore(docs): update repo.md",
        "chore(editor): update 2 files",
        "chore: update 2 files",
    ]);
});

// The person who answers for the conversation, by the commit identity they set, as the owner's policy names people.
test("names the conversation's owner as its author, in a co-author line, or not at all", async () => {
    const ada = { name: "Ada Lovelace", email: "42+ada@users.noreply.github.com" };
    const owner = { email: "ada@example.com", name: "Ada", since: 1 };
    const settled = async (attribution: CommitAttribution, identity?: typeof ada) => {
        const services = await servicesWith({ message: FIX, attribution, owner });
        if (identity !== undefined) {
            await memberCommitIdentities(services).set(owner.email, identity);
        }
        await settleLanding(services, "c1");
        const { message, signer } = commits.at(-1) ?? {};
        return [message?.split("\n").slice(3), signer];
    };
    expect(await settled("person", ada)).toEqual([[], { ...AGENT_GIT_AUTHOR, author: ada }]);
    expect(await settled("trailer", ada)).toEqual([["Co-authored-by: Ada Lovelace <42+ada@users.noreply.github.com>"], AGENT_GIT_AUTHOR]);
    expect(await settled("intentic", ada)).toEqual([[], AGENT_GIT_AUTHOR]);
    // Somebody who set no commit identity is not named.
    expect(await settled("person")).toEqual([[], AGENT_GIT_AUTHOR]);
});

test("includes generated paths that became attributable while the commit waited for its lock", async () => {
    await settleLanding(await servicesWith({ message: FIX, claim: async (locked) => (locked ? ["a.ts", "state-shapes.json"] : ["a.ts"]) }), "c1");
    expect(commits.map(({ paths }) => paths)).toEqual([["a.ts", "state-shapes.json"]]);
});

// A home's person only chats with it: nobody is there to commit what it lands, so it commits without the rule, and the
// chat says what the land became in history (AgentSummary.commits).
test("without the rule a land waits for its owner, but a home's is committed and filed under the land's own id", async () => {
    const filed: HomeCommit[] = [];
    await settleLanding(await servicesWith({ rules: [], message: FIX, filed }), "c1", undefined, undefined, "land-1");
    expect([describeLanding.mock.calls.length, commits]).toEqual([1, []]);

    await settleLanding(await servicesWith({ rules: [], message: FIX, home: true, filed }), "c1", undefined, undefined, "land-2");
    expect(commits.map(({ paths }) => paths)).toEqual([["a.ts"]]);
    // A commit that took nothing files nothing, and neither does anyone else's.
    commit = async () => false;
    await settleLanding(await servicesWith({ rules: [], message: FIX, home: true, filed }), "c1", undefined, undefined, "land-3");
    commit = async () => true;
    await settleLanding(await servicesWith({ message: FIX, filed }), "c1", undefined, undefined, "land-4");
    expect(filed).toEqual([{ land: "land-2", at: expect.any(Number), subject: FIX.subject, commits: [{ repo: "root", sha: HEAD }] }]);
});

// Until its version commit, a land's paths are uncommitted edits in the main tree: a second land judged then read them
// as the owner's and was refused on them, the card asking the owner to commit what the version commit took a moment later.
describe("a land into a repo whose last land is still being versioned", () => {
    // One land settling with its subject's draft held open, the way a model takes its time over it.
    const settling = async (land: Parameters<typeof servicesWith>[0] = {}) => {
        const services = await servicesWith({ message: FIX, ...land });
        const { promise, resolve: finishDraft } = Promise.withResolvers<void>();
        describeLanding.mockReturnValue(promise);
        settleLandingInBackground(services, "c1");
        return { finishDraft, settled: (capMs?: number) => versionCommitsSettled(services, ["root"], capMs) };
    };
    const subjects = (): (string | undefined)[] => commits.map(({ message }) => message.split("\n")[0]);
    const tick = (): Promise<void> => new Promise((resolve) => void setTimeout(resolve, 0));

    test("waits for that commit, hurried past its draft, before it is judged", async () => {
        const { finishDraft, settled } = await settling();
        await settled();
        // The record's message is not this land's until its draft ends, so the title heads the commit.
        expect(subjects()).toEqual(["Agent: Recent commits"]);
        finishDraft();
        await tick();
        expect(commits).toHaveLength(1);
    });

    test("with nothing waiting, the commit waits for its draft and is written under it", async () => {
        const { finishDraft, settled } = await settling();
        await tick();
        expect(commits).toEqual([]);
        finishDraft();
        await settled();
        expect(subjects()).toEqual([FIX.subject]);
    });

    test("waits on no draft when no commit is coming, nor past its cap on a commit that hangs", async () => {
        const uncommitted = await settling({ rules: [] });
        await uncommitted.settled();
        expect(commits).toEqual([]);
        uncommitted.finishDraft();

        const hung = Promise.withResolvers<boolean>();
        commit = () => hung.promise;
        const stalled = await settling();
        await stalled.settled(5);
        expect(commits).toHaveLength(1);
        hung.resolve(true);
        await stalled.settled();
    });
});
