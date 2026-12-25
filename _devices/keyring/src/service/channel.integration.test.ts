import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEYRING_RESPONSES } from "../protocol.js";
import { testDoor } from "./door.testing.js";
import { remoteTypist } from "./remote.js";

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "channel-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe("the protected service's door", () => {
    test.each(["a loopback port", "a unix socket"])("on %s answers a request that brings the token, and nothing that does not", async (where) => {
        const path = where === "a unix socket" ? join(dir, "door.sock") : undefined;
        const door = await testDoor({}, path);
        try {
            if (path !== undefined) {
                expect((await stat(path)).mode & 0o777).toBe(0o600);
            }
            const good = await door.dial("request");
            good.send({ op: "state" });
            expect(await good.nextOf(KEYRING_RESPONSES.state, 5000)).toMatchObject({ ok: true, setUp: false });
            const bad = await door.dial("request", "not-the-token".padEnd(door.token.length, "x"));
            bad.send({ op: "state" });
            expect(await bad.next()).toBeUndefined();
        } finally {
            door.close();
        }
    });

    test("turns away a helper whose proof is wrong, so no prompt or value ever reaches it", async () => {
        const door = await testDoor({ asks: { method: "passphrase" }, proven: () => Promise.resolve(false) });
        try {
            const impostor = await door.dial("helper");
            await impostor.next(5000);
            impostor.send({ method: "passphrase", passphrase: "a guess" });
            expect(await impostor.next(5000)).toContain('"ok":false');
            expect(door.link.ready).toBe(false);
            expect(await remoteTypist(door.link).inspect({ kind: "window" })).toMatchObject({ ok: false });
        } finally {
            door.close();
        }
    });

    // The Linux service lets go of a helper let in before setup, whose `unset` proof named no process for polkit.
    test("holds a setup until a helper is let in, and ends the line of one it drops", async () => {
        const door = await testDoor();
        try {
            expect(await door.link.whenReady(0)).toBe(false);
            const waiting = door.link.whenReady(5000);
            const helper = await door.dial("helper");
            await helper.next(5000);
            helper.send({ method: "unset" });
            expect(await helper.next(5000)).toBe(JSON.stringify({ ok: true }));
            expect(await waiting).toBe(true);
            door.link.drop();
            expect(door.link.ready).toBe(false);
            expect(await helper.next(5000)).toBeUndefined();
            expect(helper.closed).toBe(true);
        } finally {
            door.close();
        }
    });
});
