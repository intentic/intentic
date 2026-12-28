import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { SANDBOX_ROUTES } from "@intentic/sandbox-contract";
import { RAW_ROUTE_LIST } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { Hono } from "hono";
import type { AppEnv } from "../app-env.js";
import { AUDITED_CHANGES, AUDITED_READS, auditRequests, noteAudit } from "./audit-http.js";
import { personActor } from "../auth/actor.js";

const routeNames = new Set([...SANDBOX_ROUTES, ...RAW_ROUTE_LIST].map((route) => route.name));

// A name that matches no route would audit nothing, silently: a renamed route must be renamed here too.
test("every audited route name is a route this build serves", () => {
    const unknown = [...AUDITED_CHANGES.keys(), ...AUDITED_READS.keys()].filter((name) => !routeNames.has(name));
    expect(unknown).toEqual([]);
});

// A tiny app standing in for the daemon's: a person set the way the bearer middleware sets it, the audit middleware
// above it, and routes answering what the real ones would.
const appWith = (reads: boolean, recorded: AuditEvent[], tier: "owner" | "viewer" = "owner") => {
    const app = new Hono<AppEnv>();
    app.use("*", auditRequests({ record: (event) => recorded.push(event), recordsReads: () => reads }));
    app.use("*", async (c, next) => {
        c.set("actor", personActor({ email: "Ann@Example.com", tier, methods: ["google"] }));
        await next();
    });
    app.options("*", (c) => c.body(null, 204));
    app.post("/settings", (c) => {
        noteAudit({ details: { changed: [{ key: "chatPages", from: true, to: false }] } });
        return c.json({ ok: true });
    });
    app.post("/system/session", (c) => {
        noteAudit({ skip: true });
        return c.json({ ok: true });
    });
    app.delete("/secrets/gates/:subject", (c) => (tier === "owner" ? c.json({ ok: true }) : c.json({ error: "no" }, 403)));
    app.get("/workspace/file", (c) => c.json({ content: "x" }));
    app.get("/agents", (c) => c.json([]));
    return app;
};

test("a change is recorded with its actor, target and the details its handler noted", async () => {
    const recorded: AuditEvent[] = [];
    const app = appWith(false, recorded);
    await app.request("/settings", { method: "POST" });
    await app.request("/secrets/gates/GITHUB%2FTOKEN", { method: "DELETE" });
    expect(recorded).toEqual([
        {
            actor: { kind: "member", email: "ann@example.com", role: "owner" },
            action: "settings.change",
            details: { changed: [{ key: "chatPages", from: true, to: false }] },
        },
        { actor: { kind: "member", email: "ann@example.com", role: "owner" }, action: "secret.gate.remove", target: "GITHUB/TOKEN" },
    ]);
});

test("a refused change is recorded as refused; a skipped one and unaudited routes are not recorded", async () => {
    const recorded: AuditEvent[] = [];
    const app = appWith(false, recorded, "viewer");
    await app.request("/secrets/gates/GITHUB_TOKEN", { method: "DELETE" });
    await app.request("/system/session", { method: "POST" });
    await app.request("/agents");
    expect(recorded).toEqual([
        { actor: { kind: "member", email: "ann@example.com", role: "viewer" }, action: "secret.gate.remove", target: "GITHUB_TOKEN", outcome: "refused" },
    ]);
});

// 2026-12-28: a card the owner had discarded read as deleted by the sandbox itself two seconds before.
test("a browser asking whether it may send a change records nothing: only the change it then sends does", async () => {
    const recorded: AuditEvent[] = [];
    const app = appWith(true, recorded);
    await app.request("/secrets/gates/GITHUB_TOKEN", { method: "OPTIONS" });
    await app.request("/workspace/file?path=notes/a.md", { method: "OPTIONS" });
    expect(recorded).toEqual([]);
    await app.request("/secrets/gates/GITHUB_TOKEN", { method: "DELETE" });
    expect(recorded.map(({ actor, action }) => [actor.kind, action])).toEqual([["member", "secret.gate.remove"]]);
});

test("reads are recorded only while recordReads is on", async () => {
    const off: AuditEvent[] = [];
    await appWith(false, off).request("/workspace/file?path=notes/a.md");
    expect(off).toEqual([]);
    const on: AuditEvent[] = [];
    await appWith(true, on).request("/workspace/file?path=notes/a.md");
    expect(on).toEqual([{ actor: { kind: "member", email: "ann@example.com", role: "owner" }, action: "file.read", target: "notes/a.md" }]);
});
