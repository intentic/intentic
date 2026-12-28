import { networkCodeOf } from "@intentic/base/errors";

/* WHETHER THIS SANDBOX HAS THE INTERNET AT ALL, asked so that a dropped connection is not read as an AI provider being down
   (2026-12-28). Both end a turn on the same errors, and the provider's six tries over 38 minutes were spent long before the
   morning after a night offline: the agent sat waiting for somebody to press.

   Gone means that nothing out there answers, never that one host does not. A provider down, a provider whose name does
   not resolve and a single blocked host all leave the other sites answering. So does a captive portal, whose own page or
   certificate is an answer, though not the one asked for: that is `unclear`, which holds nothing new and lets nothing go.

   Asked only while something waits on the answer: once as a turn fails the way a lost connection would
   (agent/run/frames/failed-turn.ts), and by the resume pass while it holds a turn for the connection (turn-resume.ts). The
   sites are told nothing but that somebody asked for their front page: no account, sandbox, provider or project. */
export type Internet = "online" | "unclear" | "gone";

export interface InternetPorts {
    /** Asks the sites (`askSites`), one round. */
    readonly ask: () => Promise<Internet>;
    /** Since when this sandbox's link to its edge has been up, where that edge is across the internet (own-link.ts). */
    readonly linkUpSince: () => number | undefined;
}

// Boot's, or a test's. Without them nothing is asked and nothing is ever gone, which is every failure read as before.
let ports: InternetPorts | undefined;

interface Reading {
    readonly internet: Internet;
    readonly at: number;
}
let last: Reading | undefined;
let asking: Promise<Internet> | undefined;
// When the connection was first read as there after it was last read as anything else: what the turns waiting for it are
// spread out from.
let backSince: number | undefined;

/** Gives the reading its sites and link; answers the undo, which also forgets what was read. */
export const provideInternet = (given: InternetPorts): (() => void) => {
    ports = given;
    return () => {
        ports = undefined;
        last = undefined;
        asking = undefined;
        backSince = undefined;
    };
};

// How long one reading answers for: every turn of a fleet dies of the same dropped connection within seconds, and the
// resume pass runs on many events besides its own clock. Shorter than the pass's own look (INTERNET_LOOK_MS), so that is always asked.
const FRESH_MS = 10_000;

const fresh = (reading: Reading, linkUpSince: number | undefined, now: number): boolean =>
    now >= reading.at && now - reading.at < FRESH_MS && (linkUpSince === undefined || linkUpSince <= reading.at);

const ask = async ({ ask: asked, linkUpSince }: InternetPorts, now: number): Promise<Internet> => {
    const said = await asked();
    /* The link stands in where the sites say nothing: a network that lets out only what it lists blocks them all, and an
       edge that answers is as good a proof. Never asked first: netd takes up to 45 seconds to notice a link that died, and
       a turn can fail sooner. One failing in those seconds is read as the provider's, and asked about again before
       its first retry goes (turn-resume.ts), so it costs no try. */
    const internet = said !== "online" && linkUpSince() !== undefined ? "online" : said;
    last = { internet, at: now };
    backSince = internet === "online" ? (backSince ?? now) : undefined;
    return internet;
};

/** How this sandbox stands with the internet now, by a reading at most ten seconds old. */
export const internetNow = async (now: number = Date.now()): Promise<Internet> => {
    if (ports === undefined) {
        return "online";
    }
    if (last !== undefined && fresh(last, ports.linkUpSince(), now)) {
        return last.internet;
    }
    asking ??= ask(ports, now).finally(() => {
        asking = undefined;
    });
    return asking;
};

/** When the connection came back, in epoch ms: the first reading that found it since it was last gone. Undefined while it is not there. */
export const internetBackSince = (): number | undefined => backSince;

/* THE SITES. Independent operators, so no one of them down or blocked decides it, and two AI vendors among them, since those
   are what a network that lets out little else would let through. `http:` is there for the captive portal that drops
   every secure connection rather than answering it: it answers this one with a page, where the site says 204. */
interface Site {
    readonly url: string;
    // What the site itself answers, for one nothing proves the name of; absent, its certificate did.
    readonly status?: number;
}
const SITES: readonly Site[] = [
    { url: "https://www.gstatic.com/generate_204" },
    { url: "https://www.cloudflare.com/" },
    { url: "https://www.apple.com/" },
    { url: "https://api.anthropic.com/" },
    { url: "https://api.openai.com/" },
    { url: "http://www.gstatic.com/generate_204", status: 204 },
];

// How long a site has to answer. A lookup with no resolver to ask can hold one of the daemon's 32 file threads for longer
// than this (docker-entrypoint.sh UV_THREADPOOL_SIZE), which is why the round is six sites and not twenty.
const ANSWER_MS = 4_000;

// The errors of a request nothing answered: no name, no route, no reply, or the connection refused or cut on the way.
// Anything else (a certificate that is not the site's, a reply that is not HTTP) came from something that answered.
const SILENCE: ReadonlySet<string> = new Set([
    "ENOTFOUND",
    "EAI_AGAIN",
    "EAI_FAIL",
    "ENETDOWN",
    "ENETUNREACH",
    "EHOSTDOWN",
    "EHOSTUNREACH",
    "EADDRNOTAVAIL",
    "ETIMEDOUT",
    "ECONNREFUSED",
    "ECONNRESET",
    "ECONNABORTED",
    "EPIPE",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_SOCKET",
]);

const answerOf = async ({ url, status }: Site, get: typeof fetch, over: AbortSignal): Promise<Internet> => {
    const late = AbortSignal.timeout(ANSWER_MS);
    try {
        const answer = await get(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.any([over, late]) });
        return status === undefined || answer.status === status ? "online" : "unclear";
    } catch (error) {
        const code = networkCodeOf(error);
        return late.aborted || (code !== undefined && SILENCE.has(code)) ? "gone" : "unclear";
    }
};

/** One round of the sites: `online` as soon as one answers for itself, `gone` only once every one of them has said nothing. */
export const askSites = async (get: typeof fetch = fetch): Promise<Internet> => {
    const over = new AbortController();
    try {
        return await new Promise<Internet>((resolve) => {
            let left = SITES.length;
            let answered = false;
            for (const site of SITES) {
                void answerOf(site, get, over.signal).then((said) => {
                    left -= 1;
                    answered ||= said === "unclear";
                    if (said === "online") {
                        resolve("online");
                    } else if (left === 0) {
                        resolve(answered ? "unclear" : "gone");
                    }
                });
            }
        });
    } finally {
        // The rest are not worth waiting for once one has answered.
        over.abort();
    }
};
