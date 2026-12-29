import type { SandboxHosted } from "@intentic/api-contract";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { connectedByAddress } from "./connectedByAddress";

// A sandbox from another platform, connected here by its address, could only be taken off the rail through Remove, whose
// dialog offered to delete its container. These pin which rows are only pointers, so they disconnect instead.

const ADDRESS = `https://sandbox-aaaaaaaaaaaa.elsewhere.test`;
const HOSTED: SandboxHosted = { region: `fra`, state: `awake`, warm: true };

describe(`connectedByAddress`, () => {
    it(`is a row whose address no daemon ever confirmed with this row's token`, () => {
        expect(connectedByAddress(sandboxSummary({ id: `a`, daemonUrl: ADDRESS }))).toBe(true);
        expect(connectedByAddress(sandboxSummary({ id: `a`, daemonUrl: ADDRESS, daemonVersion: null }))).toBe(true);
    });

    it(`is a row this platform's directory lists on the sandbox's own signed word, whatever else it heard`, () => {
        expect(connectedByAddress(sandboxSummary({ id: `a`, daemonUrl: ADDRESS, daemonVersion: `1.2.3`, identityPinned: true }))).toBe(true);
    });

    // 2026-12-29: a sandbox from another platform, connected by its address, whose sign-in was never raised: the editor
    // looked for the id of the row's own token there, and its page said "busy" for as long as it was open.
    it(`is a row whose address carries another id than its own token, whatever version it once heard`, () => {
        const row = { id: `a`, daemonUrl: ADDRESS, localHostname: `bbbbbbbbbbbb.local.here.test`, daemonVersion: `1.2.3` };
        expect(connectedByAddress(sandboxSummary(row))).toBe(true);
    });

    it(`is not a sandbox set up here with the row's own token, though no version was ever heard from it`, () => {
        expect(connectedByAddress(sandboxSummary({ id: `a`, daemonUrl: ADDRESS, localHostname: `aaaaaaaaaaaa.local.here.test` }))).toBe(false);
    });

    it(`is not a sandbox that checks in here, one never set up, one we run, or someone else's`, () => {
        expect(connectedByAddress(sandboxSummary({ id: `a`, daemonUrl: ADDRESS, daemonVersion: `1.2.3` }))).toBe(false);
        expect(connectedByAddress(sandboxSummary({ id: `a` }))).toBe(false);
        expect(connectedByAddress(sandboxSummary({ id: `a`, daemonUrl: ADDRESS, hosted: HOSTED }))).toBe(false);
        expect(connectedByAddress(sandboxSummary({ id: `a`, daemonUrl: ADDRESS, tier: `collaborator` }))).toBe(false);
    });
});
