/* robots.txt, parsed the way Google documents it: rules grouped by user-agent (several agent lines can share one group). */
import { globSource } from "./links.js";

export interface RobotsRules {
    readonly allows: string[];
    readonly disallows: string[];
    readonly crawlDelayS: number | undefined;
    readonly sitemaps: string[];
}

export const EVERYTHING_ALLOWED: RobotsRules = { allows: [], disallows: [], crawlDelayS: undefined, sitemaps: [] };

const OUR_NAME = "webq";

export const parseRobots = (text: string): RobotsRules => {
    interface Group {
        agents: string[];
        allows: string[];
        disallows: string[];
        crawlDelayS: number | undefined;
    }
    const groups: Group[] = [];
    const sitemaps: string[] = [];
    let current: Group | undefined;
    let openForAgents = false;
    for (const rawLine of text.split("\n")) {
        const line = (rawLine.split("#")[0] ?? "").trim();
        const colon = line.indexOf(":");
        if (colon < 0) {
            continue;
        }
        const field = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        if (field === "sitemap") {
            sitemaps.push(value);
            continue;
        }
        if (field === "user-agent") {
            if (!openForAgents || current === undefined) {
                current = { agents: [], allows: [], disallows: [], crawlDelayS: undefined };
                groups.push(current);
                openForAgents = true;
            }
            current.agents.push(value.toLowerCase());
            continue;
        }
        openForAgents = false;
        if (current === undefined) {
            continue;
        }
        if (field === "allow") {
            current.allows.push(value);
        } else if (field === "disallow") {
            current.disallows.push(value);
        } else if (field === "crawl-delay") {
            const delay = Number(value);
            current.crawlDelayS = Number.isFinite(delay) ? delay : undefined;
        }
    }
    // Repeated matching groups are one logical group (RFC 9309 §2.2.1); wildcard rules apply only when none name webq.
    const named = groups.filter((group) => group.agents.some((agent) => agent.includes(OUR_NAME)));
    const chosen = named.length > 0 ? named : groups.filter((group) => group.agents.includes("*"));
    return {
        allows: chosen.flatMap((group) => group.allows),
        disallows: chosen.flatMap((group) => group.disallows),
        crawlDelayS: chosen.find((group) => group.crawlDelayS !== undefined)?.crawlDelayS,
        sitemaps,
    };
};

interface CompiledRule {
    readonly length: number;
    readonly pattern: RegExp;
}

interface CompiledRobots {
    readonly allows: readonly CompiledRule[];
    readonly disallows: readonly CompiledRule[];
}

const compilePatterns = (patterns: readonly string[]): CompiledRule[] =>
    patterns
        .filter((pattern) => pattern !== "")
        .map((pattern) => {
            const anchored = pattern.endsWith("$");
            return {
                length: pattern.length,
                pattern: new RegExp(`^${globSource(anchored ? pattern.slice(0, -1) : pattern)}${anchored ? "$" : ""}`),
            };
        })
        // Longest first so the first match is guaranteed to be the longest match.
        .toSorted((a, b) => b.length - a.length);

// Cached per RobotsRules instance so `isAllowed` never recompiles regexes per URL during a crawl.
const compiledCache = new WeakMap<RobotsRules, CompiledRobots>();

const compiledOf = (rules: RobotsRules): CompiledRobots => {
    let compiled = compiledCache.get(rules);
    if (compiled === undefined) {
        compiled = { allows: compilePatterns(rules.allows), disallows: compilePatterns(rules.disallows) };
        compiledCache.set(rules, compiled);
    }
    return compiled;
};

export const isAllowed = (rules: RobotsRules, path: string): boolean => {
    const compiled = compiledOf(rules);
    const disallow = longestMatch(compiled.disallows, path);
    if (disallow === undefined) {
        return true;
    }
    const allow = longestMatch(compiled.allows, path);
    // Ties go to allow, per the spec's "least restrictive" rule.
    return allow !== undefined && allow >= disallow;
};

/** Length of the longest pattern in `rules` (sorted longest-first) matching `path`, or undefined when none match. */
const longestMatch = (rules: readonly CompiledRule[], path: string): number | undefined => {
    for (const rule of rules) {
        if (rule.pattern.test(path)) {
            return rule.length;
        }
    }
    return undefined;
};
