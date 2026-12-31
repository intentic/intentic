// Pins how a followed run is read out of what the `devices` command prints, which is all a session knows of the VM's computer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { reachedOn, readRun, readStart, runIdOf } from "./session.mjs";

test("a run that is going and one that ended at once both give their id", () => {
    assert.equal(runIdOf("Started probe as probe-522dc5 (pid 15680) in C:\\Program Files\\PowerShell\\7. Its output goes to C:\\x.log."), "probe-522dc5");
    assert.equal(runIdOf("probe (probe-dbdae6) exited with code 3 within 1.5s of starting.\nIts last output:\nhello"), "probe-dbdae6");
    assert.equal(runIdOf('"omen" is not connected right now'), undefined);
});

test("what the program printed is told from what the follower says", () => {
    const text = "▸ x-1 runs on omen, not in this sandbox: this terminal follows what it prints there.\n  Ctrl+C stops it on omen\r\nonboarding-vm: address 172.18.1.2\r\n■ x-1 exited with code 0\n";
    assert.deepEqual(readRun(text), { code: 0, printed: ["onboarding-vm: address 172.18.1.2"] });
});

test("a failure keeps its code, and a run nobody saw end has none", () => {
    assert.equal(readRun("no room\n■ x-1 exited with code 5\n").code, 5);
    assert.equal(readRun("■ ended (its exit code is unknown: it ended while the agent was not watching) on omen\n").code, undefined);
});

test("the VM's address is told from what else its computer said", () => {
    assert.deepEqual(readStart(["archlinux: something of its own", "onboarding-vm: address 172.18.1.2", "onboarding-vm: installing WSL fails"]), {
        address: "172.18.1.2",
        notes: ["installing WSL fails"],
    });
});

test("the address behind a local port is found among the open ones", () => {
    const list = "10.0.0.7:33890 through rog → http://127.0.0.1:5000  (since x)\n172.18.1.2:3389 through omen → http://127.0.0.1:33890  (since x)\n";
    assert.equal(reachedOn(list, 33_890), "172.18.1.2:3389");
    assert.equal(reachedOn("No device port is open here.", 33_890), undefined);
});
