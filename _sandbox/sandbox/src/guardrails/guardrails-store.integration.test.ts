import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GUARDRAILS_DEFAULT } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { fileGuardrails, GUARDRAILS_UNREADABLE } from "./guardrails-store.js";

// The owner's guardrails on disk: Comfort with no overrides until written, private to the daemon's user, nothing written
// that the schema refuses, and the stricter reading (Secure) while a file is there but cannot be read.

const store = () => {
    const path = join(mkdtempSync(join(tmpdir(), "guardrails-")), "guardrails.json");
    return { path, guardrails: fileGuardrails(path) };
};

test("reads a missing file as Comfort with no overrides, and keeps what the owner writes, readable only by the daemon's user", async () => {
    const { path, guardrails } = store();
    expect(await guardrails.get()).toEqual({ guardrails: GUARDRAILS_DEFAULT, unreadable: false });
    const heard: string[] = [];
    guardrails.onSet(() => heard.push("set"));
    await guardrails.update((current) => ({ ...current, posture: "secure", items: { "secrets.newHost:GITHUB_TOKEN": "allow" } }));
    expect(await fileGuardrails(path).get()).toEqual({
        guardrails: { posture: "secure", useCases: {}, items: { "secrets.newHost:GITHUB_TOKEN": "allow" }, paymentCapUsd: "10" },
        unreadable: false,
    });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(heard).toEqual(["set"]);
});

test("writes nothing the schema refuses", async () => {
    const { path, guardrails } = store();
    await expect(guardrails.update((current) => ({ ...current, useCases: { "sandbox.commands": "queue" } }))).rejects.toThrow(
        "sandbox.commands cannot be set to queue",
    );
    expect(existsSync(path)).toBe(false);
});

test("reads a file it cannot read as Secure, and an owner's write starts again from that reading", async () => {
    const { path, guardrails } = store();
    writeFileSync(path, "{ not json");
    expect(await guardrails.get()).toEqual({ guardrails: GUARDRAILS_UNREADABLE, unreadable: true });
    expect(GUARDRAILS_UNREADABLE.posture).toBe("secure");
    await guardrails.update((current) => ({ ...current, useCases: { "devices.commands": "allow" } }));
    expect(await guardrails.get()).toEqual({
        guardrails: { posture: "secure", useCases: { "devices.commands": "allow" }, items: {}, paymentCapUsd: "10" },
        unreadable: false,
    });
    expect(readFileSync(`${path}.corrupt`, "utf8")).toBe("{ not json");
});
