import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { CONNECT_TOKEN_HEADER } from "./headers.js";
import { ingressPath, PLATFORM_INGRESS } from "./routes.js";
import {
    AdoptionBodySchema,
    AnnounceAcceptedSchema,
    AnnounceBodySchema,
    BootReportBodySchema,
    FarewellBodySchema,
    FleetProvisionBodySchema,
    HostWakesAnswerSchema,
    HostWakesAskSchema,
    ingressRefusalOf,
    LocalDnsBodySchema,
    OrgPolicyAnswerSchema,
    OrgPolicyFetchBodySchema,
    PresentationSchema,
    presentationDigest,
    SetupClaimFormSchema,
    SetupReportBodySchema,
} from "./ingress-schemas.js";

// The bodies machines of earlier releases send, byte for byte as their code builds them: a platform of this release
// must keep reading every one.
describe("bodies an older machine sends still parse", () => {
    it("an announce from a daemon that names nothing but its address", () => {
        expect(AnnounceBodySchema.parse({ daemonUrl: "https://abc123def456.intentic.dev" })).toEqual({
            daemonUrl: "https://abc123def456.intentic.dev",
        });
    });

    it("an announce whose labels it cannot read keeps the announce and drops the labels", () => {
        const body = { daemonUrl: "https://abc123def456.intentic.dev", version: 7, instance: "", host: "x".repeat(500), os: " windows ", extra: 1 };
        expect(AnnounceBodySchema.parse(body)).toEqual({ daemonUrl: "https://abc123def456.intentic.dev", os: "windows" });
    });

    it("an announce keeps a takeover marker and the manager, and drops a malformed takeover rather than the announce", () => {
        const takeover = { v: 1 as const, at: 1_762_800_000_000, by: "claim" as const, machineId: "m-1", host: "z440" };
        expect(AnnounceBodySchema.parse({ daemonUrl: "https://abc123def456.intentic.dev", manager: "compose", takeover })).toEqual({
            daemonUrl: "https://abc123def456.intentic.dev",
            manager: "compose",
            takeover,
        });
        expect(
            AnnounceBodySchema.parse({ daemonUrl: "https://abc123def456.intentic.dev", manager: "kubernetes", takeover: { v: 2, at: "soon" } }),
        ).toEqual({ daemonUrl: "https://abc123def456.intentic.dev" });
    });

    it("an announce keeps the moment of the first finished turn, and drops one that is not a moment rather than the announce", () => {
        expect(AnnounceBodySchema.parse({ daemonUrl: "https://abc123def456.intentic.dev", firstTurnAt: 1_764_150_000_000 })).toEqual({
            daemonUrl: "https://abc123def456.intentic.dev",
            firstTurnAt: 1_764_150_000_000,
        });
        for (const firstTurnAt of ["2026-11-26T10:00:00Z", 0, -5, 1.5, 8_640_000_000_000_001]) {
            expect(AnnounceBodySchema.parse({ daemonUrl: "https://abc123def456.intentic.dev", firstTurnAt })).toEqual({
                daemonUrl: "https://abc123def456.intentic.dev",
            });
        }
    });

    it("an announce keeps the version-2 tokens it names that this platform knows, and drops anything else rather than the announce", () => {
        const url = "https://abc123def456.intentic.dev";
        expect(AnnounceBodySchema.parse({ daemonUrl: url, tokens: ["sp2", "zz9", "pa2"] })).toEqual({ daemonUrl: url, tokens: ["pa2", "sp2"] });
        expect(AnnounceBodySchema.parse({ daemonUrl: url, tokens: ["pa2", "sp2", "ot2"] })).toEqual({ daemonUrl: url, tokens: ["pa2", "sp2", "ot2"] });
        for (const tokens of ["pa2", [1, 2], Array.from({ length: 17 }, () => "pa2")]) {
            expect(AnnounceBodySchema.parse({ daemonUrl: url, tokens })).toEqual({ daemonUrl: url });
        }
        // A daemon from before the field, and the answer's own new field, which an older daemon's parse strips.
        expect(AnnounceBodySchema.parse({ daemonUrl: url })).toEqual({ daemonUrl: url });
        expect(AnnounceAcceptedSchema.parse({ ok: true, identityKeyPq: "AAAA" })).toEqual({ ok: true, identityKeyPq: "AAAA" });
    });

    it("an announce at an address that is not https is refused", () => {
        expect(AnnounceBodySchema.safeParse({ daemonUrl: "http://abc123def456.intentic.dev" }).success).toBe(false);
    });

    it("a boot report from before `retrying`, `boot`, `cpu` and `drift`", () => {
        expect(BootReportBodySchema.parse({ reach: "unreachable", detail: "no tunnel" })).toEqual({ reach: "unreachable", detail: "no tunnel" });
    });

    it("a boot report keeps `retrying` and `drift`, and drops what no schema states", () => {
        const drift = [{ key: "connect", missing: ["CONNECT_TOKEN"], enables: "the platform", lost: "nothing", repair: "run setup again" }];
        expect(BootReportBodySchema.parse({ reach: "unreachable", retrying: false, drift, at: "client-side", secret: "x" })).toEqual({
            reach: "unreachable",
            retrying: false,
            drift,
        });
    });

    it("an adoption from a daemon that remembers no name, logo or version", () => {
        const body = { ticket: "t", grant: "g", daemonUrl: "https://abc123def456.intentic.dev", owner: "o@example.com" };
        expect(AdoptionBodySchema.parse(body)).toEqual(body);
    });

    it("a setup report with no `failed`, and a claim form naming only its code", () => {
        expect(SetupReportBodySchema.parse({ code: "c", stage: "pulling-image" })).toEqual({ code: "c", stage: "pulling-image", failed: [] });
        expect(SetupClaimFormSchema.parse({ code: "c" })).toEqual({ code: "c" });
    });

    it("a farewell naming nobody, or something that is not a name", () => {
        expect(FarewellBodySchema.parse({})).toEqual({});
        expect(FarewellBodySchema.parse({ removedBy: 42 })).toEqual({});
        expect(FarewellBodySchema.parse({ removedBy: `  ic on rog ${"x".repeat(200)}` })).toEqual({ removedBy: `ic on rog ${"x".repeat(110)}` });
    });

    it("an empty local-dns body asks for the record to be withdrawn", () => {
        expect(LocalDnsBodySchema.parse({})).toEqual({});
    });

    it("a provision with no definition", () => {
        expect(FleetProvisionBodySchema.parse({ name: "  scratch " })).toEqual({ name: "scratch" });
    });

    it("an org-policy fetch from a daemon that holds no edition, or names one it cannot", () => {
        expect(OrgPolicyFetchBodySchema.parse({})).toEqual({});
        expect(OrgPolicyFetchBodySchema.parse({ applied: "three" })).toEqual({});
        expect(OrgPolicyFetchBodySchema.parse({ applied: 3 })).toEqual({ applied: 3 });
    });
});

// (2026-10-19) A wakes ask may name how long the platform may hold it, and the answer says whether it did. Both sides
// of every release keep talking: an `ic` from before names no wait, and a platform from before answers with no `held`.
// The daemon keeps a copy of its name and logo and asks for them again only when an announce's digest differs from its
// copy's, so both ends must reach the same value for the same pair, and an answer from either side of the change parses.
describe("a sandbox's presentation", () => {
    it("digests to the first 32 hex characters of SHA-256 over the name, a newline and the logo", async () => {
        expect(await presentationDigest("radarsu-intentic", "data:image/webp;base64,AA==")).toBe("02b432befa9d920e3ee21b6ef5d0a5e6");
        // No logo, an empty one and a null column are one pair: the platform's row says null, a daemon's copy leaves it out.
        expect(await presentationDigest("workspace", undefined)).toBe("d2e9f563419699d12f7be092973f94a2");
        expect(await presentationDigest("workspace", null)).toBe("d2e9f563419699d12f7be092973f94a2");
        expect(await presentationDigest("workspace", "")).toBe("d2e9f563419699d12f7be092973f94a2");
    });

    it("parses an older platform's answers, which carry no digest", () => {
        expect(AnnounceAcceptedSchema.parse({ ok: true, platformId: "s1" })).toEqual({ ok: true, platformId: "s1" });
        expect(PresentationSchema.parse({ name: "workspace" })).toEqual({ name: "workspace" });
        expect(PresentationSchema.parse({ name: "workspace", digest: "d2e9f563419699d12f7be092973f94a2" })).toEqual({
            name: "workspace",
            digest: "d2e9f563419699d12f7be092973f94a2",
        });
    });
});

describe("a wakes ask", () => {
    const asks = [{ sandbox: "abc123def456", key: "k".repeat(64) }];

    it("from an ic that names no wait is the ask it always was, and an older platform's answer has no `held`", () => {
        expect(HostWakesAskSchema.parse({ asks })).toEqual({ asks });
        expect(HostWakesAnswerSchema.parse({ wake: ["abc123def456"] })).toEqual({ wake: ["abc123def456"] });
    });

    it("may ask to be held for up to thirty seconds, in whole milliseconds", () => {
        expect(HostWakesAskSchema.parse({ asks, waitMs: 25_000 })).toEqual({ asks, waitMs: 25_000 });
        expect(HostWakesAskSchema.parse({ asks, waitMs: 0 })).toEqual({ asks, waitMs: 0 });
        expect(HostWakesAskSchema.safeParse({ asks, waitMs: 30_001 }).success).toBe(false);
        expect(HostWakesAskSchema.safeParse({ asks, waitMs: -1 }).success).toBe(false);
        expect(HostWakesAskSchema.safeParse({ asks, waitMs: 1.5 }).success).toBe(false);
        expect(HostWakesAnswerSchema.parse({ wake: [], held: true })).toEqual({ wake: [], held: true });
    });
});

describe("ingressRefusalOf", () => {
    it("reads today's JSON refusal, a JSON message, and an older platform's text", () => {
        expect(ingressRefusalOf(`{"error":"unknown sandbox"}`)).toBe("unknown sandbox");
        expect(ingressRefusalOf(`{"message":"the upstream lane mirrors reads only"}`)).toBe("the upstream lane mirrors reads only");
        expect(ingressRefusalOf("error: this sandbox was deleted")).toBe("this sandbox was deleted");
        expect(ingressRefusalOf("<html>502 Bad Gateway</html>")).toBe("<html>502 Bad Gateway</html>");
    });

    it("has nothing to say for an empty body or an empty error", () => {
        expect(ingressRefusalOf("  ")).toBeUndefined();
        expect(ingressRefusalOf(`{"error":""}`)).toBeUndefined();
    });
});

describe("an org-policy answer", () => {
    it("says unbound with null, and fills a section-less policy as all open", () => {
        expect(OrgPolicyAnswerSchema.parse({ policy: null })).toEqual({ policy: null });
        expect(OrgPolicyAnswerSchema.parse({ policy: { orgId: "o", orgName: "Gmina", version: 2 } }).policy?.sections).toEqual({});
    });
});

describe("the route table", () => {
    it("names each method and path once", () => {
        const keys = Object.values(PLATFORM_INGRESS).map((route) => `${route.method} ${route.path}`);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it("fills a path's parameters, each as one segment", () => {
        expect(ingressPath("reachability", { sandboxId: "abc123def456" })).toBe("/api/reachability/abc123def456");
        expect(ingressPath("hostedBuildReport", { buildId: "a/b" })).toBe("/sandbox/hosted-build-report/a%2Fb");
        expect(() => ingressPath("reachability")).toThrow("reachability: no value for {sandboxId}");
    });
});

// The callers that cannot import this module spell its values themselves: `ic` and the edge in Blood, and the Rust `ic` that Intel Macs still get.
// Each spelling is read here, so the contract and they cannot drift apart unnoticed.
describe("callers in other languages spell the contract's values", () => {
    const source = (path: string): string => readFileSync(join(repoRoot(import.meta.url), path), "utf8");

    it("`ic` sends the connect token in the contract's header", () => {
        const sent = [...source("_hosts/ic/src/platform.blood").matchAll(/\.headers\.push\(\("(x-intentic-[a-z-]+)"/gu)].map((match) => match[1]);
        expect(sent).toContain(CONNECT_TOKEN_HEADER);
        const rust = [...source("_hosts/ic/src/platform.rs").matchAll(/\.header\("(x-intentic-[a-z-]+)"/gu)].map((match) => match[1]);
        expect(rust).toContain(CONNECT_TOKEN_HEADER);
    });

    it("`ic` calls the contract's paths", () => {
        const platform = source("_hosts/ic/src/platform.blood");
        expect(platform).toContain(`"$platform_url${PLATFORM_INGRESS.setupClaim.path}"`);
        expect(platform).toContain(`"$from_host${PLATFORM_INGRESS.farewell.path}"`);
        expect(source("_hosts/ic/src/platform/reports.blood")).toContain(`"$platform_url${PLATFORM_INGRESS.setupReport.path}"`);
        expect(source("_hosts/ic/src/sandbox/fix/report.blood")).toContain(`"$platform_url${PLATFORM_INGRESS.hostReportClaim.path}"`);
        expect(source("_hosts/ic/src/sandbox/fix/report/post.blood")).toContain(`"\${report.target.platform}${PLATFORM_INGRESS.hostReport.path}"`);
        expect(source("_hosts/ic/src/sandbox/fix/report/wakes.blood")).toContain(`"$platform${PLATFORM_INGRESS.hostWakes.path}"`);
    });

    it("the Rust `ic` calls the contract's paths", () => {
        const platform = source("_hosts/ic/src/platform.rs");
        expect(platform).toContain(`{platform_url}${PLATFORM_INGRESS.setupClaim.path}"`);
        expect(platform).toContain(`{platform_url}${PLATFORM_INGRESS.setupReport.path}"`);
        expect(platform).toContain(`{from_host}${PLATFORM_INGRESS.farewell.path}"`);
        const report = source("_hosts/ic/src/sandbox/fix/report.rs");
        expect(report).toContain(`{platform_url}${PLATFORM_INGRESS.hostReportClaim.path}"`);
        expect(report).toContain(`{}${PLATFORM_INGRESS.hostReport.path}"`);
    });

    it("the edge asks the contract's paths", () => {
        expect(source("_platform/ingress/src/rules/certificate.blood")).toContain(`base_of(url)}${PLATFORM_INGRESS.edgeCertificate.path}"`);
        expect(source("_platform/ingress/src/rules/revocation.blood")).toContain(`"\${r.base}${PLATFORM_INGRESS.reachability.path.replace("{sandboxId}", "$id")}"`);
        expect(source("_platform/ingress/src/rules/own_domains.blood")).toContain(`base_of(source.url)}${PLATFORM_INGRESS.edgeDomains.path}"`);
        expect(source("_platform/ingress/src/rules/wakes.blood")).toContain(`"\${w.base}${PLATFORM_INGRESS.requestWake.path}"`);
    });
});
