import { GITHUB, GITLAB, scriptedForge } from "./forge.testing.js";
import type { FetchFn } from "./http.js";
import { type PullRequestAsk, type PullRequestRefusal, pullRequestFor } from "./pull-requests.js";

// A backup onto a review branch opens its pull request with the owner's connected account, finds the one already open,
// or, with no account for the host (or a host that refused), hands over the host's own page that opens one.

const ask = (remoteUrl: string): PullRequestAsk => ({ remoteUrl, branch: "intentic/main", base: "main", title: "Add the pricing page", body: "Saved in Intentic." });

const answered = async (remoteUrl: string, fetchFn: FetchFn, accounts = [GITHUB.account, GITLAB.account]) => {
    const warned: PullRequestRefusal[] = [];
    const answer = await pullRequestFor({ accounts: async () => accounts, fetchFn, warn: (fields) => void warned.push(fields) }, ask(remoteUrl));
    return { answer, warned };
};

const HOSTS = {
    github: {
        remote: "git@github.com:acme/web.git",
        find: "GET /pulls?state=open&head=acme%3Aintentic%2Fmain&base=main&per_page=1",
        open: { ask: "POST /pulls", body: { title: "Add the pricing page", head: "intentic/main", base: "main", body: "Saved in Intentic." } },
        one: { number: 7, html_url: "u7" },
        // GitHub's word for one opened meanwhile.
        taken: 422,
    },
    gitlab: {
        remote: "https://gitlab.example.com/group/app.git",
        find: "GET /merge_requests?state=opened&source_branch=intentic%2Fmain&target_branch=main&per_page=1",
        open: { ask: "POST /merge_requests", body: { source_branch: "intentic/main", target_branch: "main", title: "Add the pricing page", description: "Saved in Intentic." } },
        one: { iid: 7, web_url: "u7" },
        taken: 409,
    },
};

test.each(["github", "gitlab"] as const)("on %s the request open already is found, one opened meanwhile too, else a new one is opened", async (name) => {
    const { remote, find, open, one, taken } = HOSTS[name];
    const opened = { url: "u7", number: 7, branch: "intentic/main", base: "main", opened: true };
    const found = scriptedForge({ "GET /": [one] });
    expect((await answered(remote, found.fetchFn)).answer).toEqual(opened);
    expect(found.asks()).toEqual([find]);

    const fresh = scriptedForge({ "GET /": [], "POST /": one });
    expect((await answered(remote, fresh.fetchFn)).answer).toEqual(opened);
    expect(fresh.calls[1]).toMatchObject(open);

    let lists = 0;
    const raced = scriptedForge({ "GET /": () => ((lists += 1) === 1 ? [] : [one]), "POST /": new Response("exists", { status: taken }) });
    expect((await answered(remote, raced.fetchFn)).answer).toEqual(opened);
});

test("nothing between the two branches is no pull request", async () => {
    const said = { message: "Validation Failed", errors: [{ message: "No commits between main and intentic/main" }] };
    const { fetchFn } = scriptedForge({ "GET /": [], "POST /": Response.json(said, { status: 422 }) });
    expect((await answered("https://github.com/acme/web", fetchFn)).answer).toBeUndefined();
});

test("with no account for the host, or one it refuses, the answer is the host's own page to open one", async () => {
    const { fetchFn, calls } = scriptedForge({});
    expect((await answered("git@github.com:acme/web.git", fetchFn, [])).answer).toEqual({
        url: "https://github.com/acme/web/compare/main...intentic/main?expand=1",
        branch: "intentic/main",
        base: "main",
        opened: false,
    });
    expect((await answered("https://gitlab.com/team/sub/site.git", fetchFn, [])).answer).toMatchObject({ url: expect.stringContaining("https://gitlab.com/team/sub/site/-/merge_requests/new?"), opened: false });
    expect((await answered("/srv/git/site.git", fetchFn, [])).answer).toBeUndefined();
    expect(calls).toEqual([]);

    const refused = await answered("https://gitlab.example.com/group/app.git", scriptedForge({ "GET /": new Response("Bad credentials", { status: 401 }) }).fetchFn);
    expect(refused.answer).toMatchObject({ url: expect.stringContaining("https://gitlab.example.com/group/app/-/merge_requests/new?"), opened: false });
    expect(refused.warned).toEqual([{ err: expect.stringContaining("401"), host: "gitlab.example.com", branch: "intentic/main" }]);
});
