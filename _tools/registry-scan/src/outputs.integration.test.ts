import { mkdtempSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REGISTRY_FACTS_FILE } from "@intentic/registry";
import { writeScanOutputs } from "./outputs.js";
import type { ListingProposal } from "./scan.js";

const facts = { scannedAt: "2026-08-01T00:00:00.000Z", entries: [] };

const proposal: ListingProposal = {
    repo: "acme/incidents",
    entry: { name: "acme.incidents", kind: "extension", trust: "listed", version: "1.0.0", source: { source: "github", repo: "acme/incidents", sha: "9".repeat(40) } },
};

test("a proposal is a complete candidate registry beside the facts, and is gone from the next scan's outputs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "registry-outputs-"));
    const file = { name: "intentic", plugins: [] };
    await writeScanOutputs(dir, file, { facts, proposals: [proposal], warnings: [] });

    const candidate = join(dir, ".scan", "proposals", "acme.incidents", "marketplace.json");
    expect(JSON.parse(await readFile(candidate, "utf8"))).toEqual({ name: "intentic", plugins: [proposal.entry] });
    expect(JSON.parse(await readFile(join(dir, REGISTRY_FACTS_FILE), "utf8"))).toEqual(facts);

    // Nothing proposed is the steady state: the summary still lands, and no merged proposal lingers as a stale branch.
    await writeScanOutputs(dir, file, { facts, proposals: [], warnings: [] });
    expect(await readdir(join(dir, ".scan"))).toEqual(["summary.md"]);
});
