import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { AuditSettingsSchema } from "@intentic/sandbox-contract/schemas/data-protection";
import { AUDIT_INBOX_DIR } from "../auth/host/host-session.js";
import { createAuditService } from "./audit-service.js";
import { segmentPrunableAt } from "./audit-store.js";

// The service's checks run on the changes that ask for them, never on a beat: a note landing in the inbox, a save or
// hand edit of the settings, and the instant a month falls past its retention.

const serviceIn = () => {
    const historyRoot = mkdtempSync(join(tmpdir(), "audit-service-"));
    const state = { settings: AuditSettingsSchema.parse({}) };
    const warnings: string[] = [];
    const service = createAuditService({
        historyRoot,
        settings: async () => state.settings,
        secretValue: async () => undefined,
        warn: (message) => warnings.push(message),
    });
    let changed: (() => void) | undefined;
    service.start((listener) => {
        changed = listener;
        return () => {
            changed = undefined;
        };
    });
    const actions = async (): Promise<string[]> => (await service.log.list({ limit: 100 })).records.map((record) => record.action);
    return { historyRoot, state, warnings, service, actions, change: () => changed?.() };
};

test("a note a process inside the container leaves in the inbox is recorded as it lands, with no tick", async () => {
    const { historyRoot, service, actions, warnings } = serviceIn();
    const inbox = join(historyRoot, AUDIT_INBOX_DIR);
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, "1-a.json"), JSON.stringify({ actor: { kind: "system", reason: "host" }, action: "auth.sign_in" }));
    await waitFor(async () => expect(await actions()).toContain("auth.sign_in"));
    service.stop();
    expect(warnings).toEqual([]);
});

test("an audit setting changed outside a route is recorded on the settings feed's word", async () => {
    const { state, service, actions, change } = serviceIn();
    // A first check takes the settings as seen; a later change differs from them.
    await service.tick();
    state.settings = { ...state.settings, recordReads: !state.settings.recordReads };
    change();
    await waitFor(async () => expect(await actions()).toContain("audit.settings.changed_outside"));
    expect(service.recordsReads()).toBe(state.settings.recordReads);
    service.stop();
});

test("a month falls past its retention at the end of the month plus the days kept", () => {
    expect(segmentPrunableAt("2026-11.jsonl", 30)).toBe(Date.UTC(2026, 11, 1) + 30 * 86_400_000);
});
