import { expect, test } from "@playwright/test";
import { composeProvisioner } from "../src/provisioners/compose.js";
import { icProvisioner } from "../src/provisioners/ic.js";
import type { Provisioner } from "../src/provisioner.js";
import { readWorldFile } from "../src/world-file.js";

// One spec, run once per provisioning path (compose/ic). It ends at a connected sandbox: a provisioned daemon verifies
// Google ID tokens for real and answers this tier's seeded credential with 401, so the first run is not walked here.

const world = readWorldFile();

const PROVISIONERS: Record<string, () => Provisioner> = {
    compose: composeProvisioner,
    ic: icProvisioner,
};

test.skip(world.standDown !== undefined, world.standDown ?? ``);

let provisioner: Provisioner | undefined;

test.afterAll(async () => {
    await provisioner?.teardown();
    provisioner = undefined;
});

test(`a new account reaches a connected sandbox`, async ({ page }, testInfo) => {
    const make = PROVISIONERS[testInfo.project.name];
    if (make === undefined) {
        throw new Error(`no provisioner named ${testInfo.project.name} — the project and the registry have drifted`);
    }
    provisioner = make();

    // Checked before provisioning starts, so an unsupported lane fails with a message, not mid-provision.
    const standDown = await provisioner.standDown?.();
    test.skip(standDown !== undefined, standDown ?? ``);

    await page.goto(`${world.webUrl ?? ``}/`);
    await expect(page).not.toHaveURL(/\/login/);

    await provisioner.provision({ page, world });

    await page.goto(`${world.webUrl ?? ``}/workspace`);
    await expect(page).toHaveURL(/\/workspace$/, { timeout: 120_000 });
});
