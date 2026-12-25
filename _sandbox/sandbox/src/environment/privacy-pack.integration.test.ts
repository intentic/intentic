import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PRIVACY_SHIELD, type PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import { unstubbed } from "@intentic/testing";
import { createPinDriftReporter, type Pin, privacyPin } from "../compliance/org-pins.js";
import type { Services } from "../composition.js";
import { packFragment } from "../image/packs.js";
import { createLogger } from "../logger.js";
import { createOrgPolicyHolder } from "../org/org-policy.js";
import { filePrivacyPolicy, privacyShieldDocument } from "../privacy/privacy-policy.js";
import { privacyPackFragments } from "./privacy-pack.js";

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

// Whether a sandbox whose policy file holds `body` (undefined: none written) composes the readers' pack, read as the shield
// reads it: through a bound sandbox's pins when `pin` is given.
const packRides = async (body: string | undefined, pin?: Pin<PrivacyShieldPolicy>): Promise<boolean> => {
    const path = join(mkdtempSync(join(tmpdir(), "privacy-pack-")), privacyShieldDocument.path);
    if (body !== undefined) {
        writeFileSync(path, body);
    }
    const fragments = await privacyPackFragments(
        unstubbed<Services>("services", { logger, privacyShield: unstubbed("privacyShield", { policy: () => filePrivacyPolicy(path, pin).get() }) }),
    );
    expect(fragments).toEqual(fragments.length === 0 ? [] : [(await packFragment("privacy"))!]);
    return fragments.length > 0;
};
const policy = (over: Partial<PrivacyShieldPolicy>): string => JSON.stringify({ ...DEFAULT_PRIVACY_SHIELD, ...over });

test.each<[string, string | undefined, boolean]>([
    // A new sandbox starts shielded (2026-11-04) but needs none of the pack's models, so it is not asked for a rebuild.
    ["no policy was written", undefined, false],
    ["the shield is off, whatever its readers", policy({ mode: "off", images: "mask", names: "model" }), false],
    ["it masks images", policy({ mode: "on", images: "mask", names: "dictionary" }), true],
    ["it watches, finding names by model", policy({ mode: "watch", images: "allow", names: "model" }), true],
    ["neither reader is asked for", policy({ mode: "on", images: "allow", names: "dictionary" }), false],
    ["the policy predates image masking", JSON.stringify({ mode: "watch", images: "read" }), true],
    // Failing the compose over it would hold back every capability's fragment.
    ["the policy cannot be read", "{half a jso", false],
])("when %s", async (_when, body, rides) => {
    expect(await packRides(body)).toBe(rides);
});

test("a shield an organisation pins on brings the pack even when the file says off", async () => {
    const orgPolicy = createOrgPolicyHolder({ authRoot: mkdtempSync(join(tmpdir(), "privacy-pack-org-")), logger });
    await orgPolicy.accept({ orgId: "org-1", orgName: "Urząd Gminy", version: 1, sections: {}, preset: ["privacy"] });
    const pin = privacyPin(orgPolicy, async () => false, createPinDriftReporter({ logger, record: () => {} }));
    expect(await packRides(policy({ mode: "off" }), pin)).toBe(true);
});
