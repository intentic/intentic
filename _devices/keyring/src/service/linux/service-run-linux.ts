import { writeFileAtomic } from "@intentic/base/fs";
import { passphraseConsent, serialConsent } from "../../consent/consent.js";
import { type Runner, succeeded } from "../../run.js";
import { linuxServicePaths } from "./paths-linux.js";
import { type PolkitSubject, askPolkit, polkitConsent, subjectOf } from "./polkit-linux.js";
import { remoteChoicePrompt, remotePassphrasePrompt, remoteValuePrompt } from "../remote.js";
import { ServiceKey } from "../service-key.js";
import { secretSeal } from "../standing.js";
import type { ServiceRun } from "../service-run.js";
import { doorAclArgs } from "./unit-linux.js";

// The service on Linux: run by systemd as the `intentic-keyring` user, one instance per user (`intentic-keyring@<uid>`),
// the vault in /var/lib/intentic-keyring/<uid>, the door a unix socket in /run/intentic-keyring/<uid> opened to that
// uid alone by ACL. A helper proves itself, and every yes is, a polkit check the service runs itself about the helper's
// process (polkit-linux.ts); a daily unlock opens the vault with the service's own key (service-key.ts), and the
// recovery key is the way in when polkit cannot ask.

export const linuxServiceRun = (uid: string, runner: Runner): ServiceRun => {
    const paths = linuxServicePaths(uid);
    const serviceKey = new ServiceKey(paths.serviceKey, paths.vaultDir);
    let helper: PolkitSubject | undefined;
    return {
        vaultDir: paths.vaultDir,
        place: { kind: "unix", path: paths.socket },
        consent: (link) => {
            const recovery = { ...passphraseConsent(remotePassphrasePrompt(link)), askValue: remoteValuePrompt(link), choose: remoteChoicePrompt(link) };
            return serialConsent(polkitConsent({ runner, helper: () => (link.ready ? helper : undefined), serviceKey, recovery }));
        },
        helloCredential: () => Promise.resolve("intentic-keyring"),
        challenge: () => Promise.resolve({ method: "polkit" }),
        proven: async (challenge, proof) => {
            if (challenge.method !== "polkit" || proof.method !== "polkit") {
                return false;
            }
            // The pid the helper names must be a live process of this service's user; polkit then asks the person in
            // that process's session, so a process naming another's pid only gets that session's person asked.
            const subject = await subjectOf(proof.pid, uid);
            if (subject === undefined) {
                return false;
            }
            const said = await askPolkit(runner, subject, { title: "Confirm it's you", message: "You do this once each time you sign in, so Passwords can ask you things and type for you." });
            if (said === "cannot-ask") {
                // No polkit agent in that session yet (a helper a moment ahead of the desktop at boot), or none at all:
                // nobody said no, so the helper tries again shortly rather than waiting for a need (helper.ts).
                return "unasked";
            }
            if (said !== "yes") {
                return false;
            }
            helper = subject;
            return true;
        },
        beforeWrite: async (file) => await serviceKey.merged(file),
        standingSeal: secretSeal(async () => await serviceKey.secret()),
        afterSetup: async (vaultKey, link) => {
            await serviceKey.adopt(vaultKey);
            // A helper let in before setup proved nothing (`unset`), so no process is known for polkit to ask about, and
            // every yes after a first setup answered "Nobody could be asked" until the next sign-in (2026-12-04, Ubuntu
            // 24.04). Let go, the helper dials again within seconds and proves itself with polkit (helper.ts keepProving).
            if (helper === undefined) {
                link.drop();
            }
        },
        publish: async (door, log) => {
            await writeFileAtomic(paths.door, `${JSON.stringify(door)}\n`, 0o600);
            for (const args of doorAclArgs(paths)) {
                const set = await runner({ command: "setfacl", args, timeoutMs: 10_000 });
                if (!succeeded(set)) {
                    log(`setfacl ${args.join(" ")} failed (${set.missing ? "setfacl is not installed" : `exit ${String(set.exitCode)}`}): the session helper cannot reach the door`);
                }
            }
        },
    };
};
