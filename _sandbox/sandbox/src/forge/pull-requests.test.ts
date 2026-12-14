import type { GitHost } from "../capabilities/cli/git-access.js";
import type { FetchFn } from "./http.js";
import { type PullRequestAsk, type PullRequestRefusal, pullRequestFor } from "./pull-requests.js";

// A backup onto a review branch opens its pull request with the owner's connected account, finds the one already open,
// or, with no account for the host (or a host that refused), hands over the host's own page that opens one.

const githubAccount: GitHost = { provider: "github", host: "github.com", scheme: "https", apiBase: "https://api.github.test", token: "t", httpsUser: "x-access-token" };
const gitlabAccount: GitHost = {
    provider: "gitlab",
    host: "git.example.com",
    scheme: "https",
    apiBase: "https://git.example.com/api/v4",
    token: "g",
    httpsUser: "oauth2",
};

const ask = (remoteUrl: string): PullRequestAsk => ({ remoteUrl, branch: "intentic/main", base: "main", title: "Add the pricing page", body: "Saved in Intentic." });

interface Seen {
    readonly method: string;
    readonly url: string;
    readonly body?: unknown;
}

interface Host {
    readonly fetchFn: FetchFn;
    readonly seen: Seen[];
}

// A host that answers each request by its method and path; every request is kept, its JSON body read back.
const host = (answer: (seen: Seen) => Response): Host => {
    const seen: Seen[] = [];
    const fetchFn: FetchFn = async (input, init) => {
        const request: Seen = { method: init?.method ?? "GET", url: String(input) };
        const body = init?.body === undefined || init.body === null ? undefined : await new Response(init.body).json();
        const kept: Seen = body === undefined ? request : { ...request, body };
        seen.push(kept);
        return answer(kept);
    };
    return { fetchFn, seen };
};

test("GitHub with nothing open: the pull request is opened from the review branch into the tracked one", async () => {
    const { fetchFn, seen } = host((request) =>
        request.method === "GET" ? Response.json([]) : Response.json({ number: 7, html_url: "https://github.com/acme/site/pull/7" }, { status: 201 }),
    );
    const answer = await pullRequestFor({ accounts: async () => [githubAccount], fetchFn }, ask("git@github.com:acme/site.git"));
    expect(answer).toEqual({ url: "https://github.com/acme/site/pull/7", number: 7, branch: "intentic/main", base: "main", opened: true });
    expect(seen[0]?.url).toBe("https://api.github.test/repos/acme/site/pulls?state=open&head=acme%3Aintentic%2Fmain&base=main&per_page=1");
    expect(seen[1]).toEqual({
        method: "POST",
        url: "https://api.github.test/repos/acme/site/pulls",
        body: { title: "Add the pricing page", head: "intentic/main", base: "main", body: "Saved in Intentic." },
    });
});

test("GitHub with one open already: it is found, and nothing new is opened", async () => {
    const { fetchFn, seen } = host(() => Response.json([{ number: 3, html_url: "https://github.com/acme/site/pull/3" }]));
    const answer = await pullRequestFor({ accounts: async () => [githubAccount], fetchFn }, ask("https://github.com/acme/site.git"));
    expect(answer).toMatchObject({ number: 3, opened: true });
    expect(seen.map((request) => request.method)).toEqual(["GET"]);
});

test("GitHub saying one was opened meanwhile, or that nothing is between the branches", async () => {
    let lists = 0;
    const raced = host((request) => {
        if (request.method === "GET") {
            lists += 1;
            return Response.json(lists === 1 ? [] : [{ number: 9, html_url: "https://github.com/acme/site/pull/9" }]);
        }
        return Response.json({ message: "A pull request already exists for acme:intentic/main." }, { status: 422 });
    });
    expect(await pullRequestFor({ accounts: async () => [githubAccount], fetchFn: raced.fetchFn }, ask("https://github.com/acme/site"))).toMatchObject({ number: 9 });

    const empty = host((request) =>
        request.method === "GET" ? Response.json([]) : Response.json({ message: "Validation Failed", errors: [{ message: "No commits between main and intentic/main" }] }, { status: 422 }),
    );
    expect(await pullRequestFor({ accounts: async () => [githubAccount], fetchFn: empty.fetchFn }, ask("https://github.com/acme/site"))).toBeUndefined();
});

test("GitLab: the merge request open already is found, else one is opened", async () => {
    const found = host(() => Response.json([{ iid: 4, web_url: "https://git.example.com/team/site/-/merge_requests/4" }]));
    expect(await pullRequestFor({ accounts: async () => [gitlabAccount], fetchFn: found.fetchFn }, ask("https://git.example.com/team/site.git"))).toEqual({
        url: "https://git.example.com/team/site/-/merge_requests/4",
        number: 4,
        branch: "intentic/main",
        base: "main",
        opened: true,
    });
    expect(found.seen[0]?.url).toBe(
        "https://git.example.com/api/v4/projects/team%2Fsite/merge_requests?state=opened&source_branch=intentic%2Fmain&target_branch=main&per_page=1",
    );

    const fresh = host((request) => (request.method === "GET" ? Response.json([]) : Response.json({ iid: 5, web_url: "https://git.example.com/team/site/-/merge_requests/5" })));
    expect(await pullRequestFor({ accounts: async () => [gitlabAccount], fetchFn: fresh.fetchFn }, ask("https://git.example.com/team/site.git"))).toMatchObject({ number: 5 });
    expect(fresh.seen[1]?.body).toEqual({ source_branch: "intentic/main", target_branch: "main", title: "Add the pricing page", description: "Saved in Intentic." });
});

test("no account for the host: the host's page that opens one, asking nothing of any API", async () => {
    const { fetchFn, seen } = host(() => Response.json([]));
    expect(await pullRequestFor({ accounts: async () => [gitlabAccount], fetchFn }, ask("git@github.com:acme/site.git"))).toEqual({
        url: "https://github.com/acme/site/compare/main...intentic/main?expand=1",
        branch: "intentic/main",
        base: "main",
        opened: false,
    });
    expect(await pullRequestFor({ accounts: async () => [], fetchFn }, ask("https://gitlab.com/team/sub/site.git"))).toMatchObject({
        url: "https://gitlab.com/team/sub/site/-/merge_requests/new?merge_request%5Bsource_branch%5D=intentic%2Fmain&merge_request%5Btarget_branch%5D=main",
        opened: false,
    });
    expect(await pullRequestFor({ accounts: async () => [], fetchFn }, ask("/srv/git/site.git"))).toBeUndefined();
    expect(seen).toEqual([]);
});

test("a host that refuses: its page to open one, and the refusal logged", async () => {
    const warned: PullRequestRefusal[] = [];
    const { fetchFn } = host(() => new Response("Bad credentials", { status: 401 }));
    const answer = await pullRequestFor({ accounts: async () => [gitlabAccount], fetchFn, warn: (fields) => void warned.push(fields) }, ask("https://git.example.com/team/site.git"));
    expect(answer).toMatchObject({ url: expect.stringContaining("https://git.example.com/team/site/-/merge_requests/new?"), opened: false });
    expect(warned).toEqual([{ err: expect.stringContaining("401"), host: "git.example.com", branch: "intentic/main" }]);
});
