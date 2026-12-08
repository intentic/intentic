import { z } from "zod";
import { type Json, type JsonFields, ruleFor, standingOf } from "./cdp-site-rules.js";

// What the site-filtering proxy does with one command a client sends (site-filter-client.ts relays it): send it on,
// changed or not; answer it without the browser; or refuse it with the sentence the agent reads. The Target domain
// decides what the client can see and reach; a page's navigation, history and cookie reads are judged against its own
// session; everything else goes by cdp-site-rules.ts.

export const TargetInfoSchema = z.object({
    targetId: z.string(),
    type: z.string(),
    url: z.string(),
    openerId: z.string().optional(),
});
export type TargetInfo = z.infer<typeof TargetInfoSchema>;

// A target as the control line last saw it: read, and as the browser said it, to pass on unchanged.
export interface KnownTarget {
    readonly info: TargetInfo;
    readonly raw: Json;
}

/** One session the browser attached on a client's socket. */
export interface Session {
    readonly id: string;
    readonly targetId: string;
    readonly type: string;
    // The session it was attached through; undefined for the browser's own.
    readonly parent: string | undefined;
    url: string;
    // Whether the client sees it: false while a hidden one waits to be let go of, and after one was taken away.
    shown: boolean;
    // Each history entry's real URL, from the last Page.getNavigationHistory the client read.
    history: ReadonlyMap<number, string>;
}

export type Verdict =
    | { readonly kind: "send"; readonly params: JsonFields; readonly after?: (result: JsonFields) => JsonFields; readonly failed?: () => void }
    | { readonly kind: "answer"; readonly result: JsonFields; readonly afterwards?: () => void }
    | { readonly kind: "refuse"; readonly message: string };

/** What a verdict reads of the client it is for, and tells it. */
export interface VerdictHost {
    readonly sites: () => readonly string[];
    readonly paused: () => boolean;
    readonly refusal: (host: string | undefined) => string;
    // Whether the client may see a target: in a list, by id, in discovery.
    readonly targetShown: (targetId: string) => boolean;
    // Why a target is out of reach: its refused site, the pause, or that there is no such target.
    readonly refusedTarget: (targetId: string | undefined) => string;
    readonly sessionShown: (sessionId: string) => boolean;
    readonly autoAttaching: (on: boolean) => void;
    // Discovery switched on or off; on, the targets the client may see are announced after the answer.
    readonly discovering: (on: boolean) => void;
    readonly announceTargets: () => void;
    // A Target.createTarget went to the browser, was answered with its page, or failed.
    readonly createSent: () => void;
    readonly created: (targetId: string | undefined) => void;
    readonly createFailed: () => void;
}

// Chromium's own words for a target it does not have, so a hidden one reads as absent.
export const NO_TARGET = "No target with given id found";
const FLAT_ONLY = "Only the flattened protocol (flatten: true) is offered in the owner's browser.";

const ListSchema = z.array(z.custom<Json>());
const CreatedSchema = z.looseObject({ targetId: z.string() });
const HistoryEntrySchema = z.looseObject({ id: z.number().int(), url: z.string() });

const textOf = (params: JsonFields, key: string): string | undefined => z.string().safeParse(params[key]).data;
const flagOf = (params: JsonFields, key: string): boolean => z.boolean().safeParse(params[key]).data === true;

const refuse = (message: string): Verdict => ({ kind: "refuse", message });
const sendOn = (params: JsonFields): Verdict => ({ kind: "send", params });

// Each entry of a list the browser answered, kept as it came when `keep` says so of its read form.
const filtered = <T>(list: Json | undefined, schema: z.ZodType<T>, keep: (entry: T) => boolean): Json[] =>
    (ListSchema.safeParse(list).data ?? []).filter((entry) => {
        const read = schema.safeParse(entry);
        return read.success && keep(read.data);
    });

const shownTarget = (host: VerdictHost, params: JsonFields, otherwise: string): Verdict => {
    const targetId = textOf(params, "targetId");
    return targetId !== undefined && host.targetShown(targetId) ? sendOn(params) : refuse(otherwise);
};

// Target.createTarget for a blank page or an allowed site; the page it makes is the agent's own.
const createVerdict = (host: VerdictHost, params: JsonFields): Verdict => {
    if (host.paused()) {
        return refuse(host.refusal(undefined));
    }
    const standing = standingOf(textOf(params, "url") ?? "about:blank", host.sites());
    if (standing.kind === "refused") {
        return refuse(host.refusal(standing.host));
    }
    host.createSent();
    return {
        kind: "send",
        params,
        after: (result) => {
            host.created(CreatedSchema.safeParse(result).data?.targetId);
            return result;
        },
        failed: host.createFailed,
    };
};

type TargetRule = (host: VerdictHost, params: JsonFields, session: Session | undefined) => Verdict;

const TARGET_RULES: ReadonlyMap<string, TargetRule> = new Map(
    Object.entries({
    "Target.setAutoAttach": (host, params, session) => {
        if (flagOf(params, "autoAttach") && !flagOf(params, "flatten")) {
            return refuse(FLAT_ONLY);
        }
        if (session === undefined) {
            host.autoAttaching(flagOf(params, "autoAttach"));
        }
        return sendOn(params);
    },
    "Target.setDiscoverTargets": (host, params) => {
        const on = flagOf(params, "discover");
        host.discovering(on);
        return on ? { kind: "answer", result: {}, afterwards: host.announceTargets } : { kind: "answer", result: {} };
    },
    "Target.getTargets": (host, params) => ({
        kind: "send",
        params,
        after: (result) => ({ ...result, targetInfos: filtered(result["targetInfos"], TargetInfoSchema, (info) => host.targetShown(info.targetId)) }),
    }),
    "Target.getTargetInfo": (host, params) => {
        const targetId = textOf(params, "targetId");
        return targetId === undefined || host.targetShown(targetId) ? sendOn(params) : refuse(NO_TARGET);
    },
    "Target.createTarget": createVerdict,
    "Target.attachToTarget": (host, params) =>
        flagOf(params, "flatten") ? shownTarget(host, params, host.refusedTarget(textOf(params, "targetId"))) : refuse(FLAT_ONLY),
    "Target.closeTarget": (host, params) => shownTarget(host, params, NO_TARGET),
    "Target.activateTarget": (host, params) => shownTarget(host, params, NO_TARGET),
    "Target.detachFromTarget": (host, params) => {
        const sessionId = textOf(params, "sessionId");
        return sessionId !== undefined && host.sessionShown(sessionId) ? sendOn(params) : { kind: "answer", result: {} };
    },
    "Target.getBrowserContexts": (_host, params) => sendOn(params),
    } satisfies Record<string, TargetRule>),
);

// The history a page reads, each entry on a refused site blanked; its real URL is kept to refuse a jump back to it.
const historyRead =
    (host: VerdictHost, session: Session) =>
    (result: JsonFields): JsonFields => {
        const entries = ListSchema.safeParse(result["entries"]).data;
        if (entries === undefined) {
            return result;
        }
        const read = entries.map((entry) => HistoryEntrySchema.safeParse(entry).data);
        session.history = new Map(read.flatMap((entry) => (entry === undefined ? [] : [[entry.id, entry.url] as const])));
        return {
            ...result,
            entries: entries.map((entry, index) => {
                const url = read[index]?.url;
                return url !== undefined && standingOf(url, host.sites()).kind === "refused" ? { id: read[index]?.id ?? 0, url: "about:blank", userTypedURL: "about:blank", title: "", transitionType: "other" } : entry;
            }),
        };
    };

const urlVerdict = (host: VerdictHost, url: string, params: JsonFields): Verdict => {
    const standing = standingOf(url, host.sites());
    return standing.kind === "refused" ? refuse(host.refusal(standing.host)) : sendOn(params);
};

type PageRule = (host: VerdictHost, params: JsonFields, session: Session) => Verdict;

const PAGE_RULES: ReadonlyMap<string, PageRule> = new Map(
    Object.entries({
    "Page.navigate": (host, params) => urlVerdict(host, textOf(params, "url") ?? "", params),
    "Page.navigateToHistoryEntry": (host, params, session) => {
        const entryId = z.number().int().safeParse(params["entryId"]).data;
        const url = entryId === undefined ? undefined : session.history.get(entryId);
        return url === undefined ? refuse("Read the page's history first (Page.getNavigationHistory), then go to one of its entries.") : urlVerdict(host, url, params);
    },
    "Page.getNavigationHistory": (host, params, session) => ({ kind: "send", params, after: historyRead(host, session) }),
    // Without urls Chromium answers for every frame of the page, a cross-site frame's too: asked for the page's own.
    "Network.getCookies": (host, params, session) => {
        const urls = z.array(z.string()).safeParse(params["urls"]).data ?? [session.url];
        const refused = urls.map((url) => standingOf(url, host.sites())).find((standing) => standing.kind === "refused");
        return refused?.kind === "refused" ? refuse(host.refusal(refused.host)) : sendOn({ ...params, urls });
    },
    } satisfies Record<string, PageRule>),
);

const beyond = (method: string): Verdict =>
    refuse(`${method} reads or acts beyond one page's own site in the owner's browser, so it is not offered there. Do not retry it.`);

/** The verdict on `method` sent on `session` (undefined: the browser's own session). */
export const verdictOf = (host: VerdictHost, method: string, params: JsonFields, session: Session | undefined): Verdict => {
    const targetRule = TARGET_RULES.get(method);
    if (targetRule !== undefined) {
        return targetRule(host, params, session);
    }
    const pageRule = session === undefined ? undefined : PAGE_RULES.get(method);
    if (pageRule !== undefined && session !== undefined) {
        return pageRule(host, params, session);
    }
    if (method === "Browser.getWindowForTarget" && session === undefined) {
        return shownTarget(host, params, NO_TARGET);
    }
    const rule = ruleFor(method, params, session !== undefined, host.sites());
    switch (rule.kind) {
        case "forward":
            return sendOn(params);
        case "answer":
            return { kind: "answer", result: rule.result };
        case "refused":
            return refuse(host.refusal(rule.host));
        default:
            return beyond(method);
    }
};
