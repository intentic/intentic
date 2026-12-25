import type { FetchFn } from "./http.js";
import type { ForgeProject } from "./projects.js";

// One project on each forge, by the account a suite talks to it with.
export const GITHUB: ForgeProject = {
    repo: "web",
    project: "acme/web",
    account: { provider: "github", host: "github.com", scheme: "https", apiBase: "https://api.github.com", token: "gh-T", httpsUser: "x-access-token" },
};
export const GITLAB: ForgeProject = {
    repo: "app",
    project: "group/app",
    account: { provider: "gitlab", host: "gitlab.example.com", scheme: "https", apiBase: "https://gitlab.example.com/api/v4", token: "gl-T", httpsUser: "oauth2" },
};

export interface ForgeCall {
    // `METHOD path?query`, the forge's API base and the project's own path left out.
    readonly ask: string;
    readonly body?: unknown;
    readonly headers: Headers;
}

type Answer = unknown | ((call: ForgeCall) => unknown);

const PREFIXES = [GITHUB, GITLAB].flatMap(({ account, project }) => [
    `${account.apiBase}${account.provider === "github" ? `/repos/${project}` : `/projects/${encodeURIComponent(project)}`}`,
    account.apiBase,
]);

/* A forge answering each call with the first scripted `METHOD fragment` it contains: a value is a 200's JSON, a string its
   text, a Response itself; a call nothing scripts is a 404. Every call is kept, in order. */
export const scriptedForge = (script: Record<string, Answer>): { readonly fetchFn: FetchFn; readonly calls: ForgeCall[]; readonly asks: () => string[] } => {
    const calls: ForgeCall[] = [];
    const fetchFn: FetchFn = async (input, init) => {
        const url = String(input);
        const prefix = PREFIXES.find((candidate) => url.startsWith(candidate)) ?? "";
        const sent = init?.body === undefined || init.body === null ? {} : { body: JSON.parse(String(init.body)) as unknown };
        const call: ForgeCall = { ask: `${init?.method ?? "GET"} ${url.slice(prefix.length)}`, headers: new Headers(init?.headers), ...sent };
        calls.push(call);
        const hit = Object.entries(script).find(([key]) => {
            const [method, fragment = ""] = key.split(" ");
            return call.ask.startsWith(`${method} `) && call.ask.includes(fragment);
        });
        if (hit === undefined) {
            return new Response("not scripted", { status: 404 });
        }
        const answer: unknown = typeof hit[1] === "function" ? await hit[1](call) : hit[1];
        return answer instanceof Response ? answer.clone() : typeof answer === "string" ? new Response(answer) : Response.json(answer);
    };
    return { fetchFn, calls, asks: () => calls.map(({ ask }) => ask) };
};
