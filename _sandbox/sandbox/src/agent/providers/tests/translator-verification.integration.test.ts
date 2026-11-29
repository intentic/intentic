import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVerificationLedger, verificationLedgerFile } from "../translator-verification.js";

// The ledger of accounts waiting on their owner, on a real file: what a restart of the daemon or the proxy reads back.

const PAGE = "https://accounts.google.com/v3/signin/continue?plt=first";
const NEWER = "https://accounts.google.com/v3/signin/continue?plt=second";

let dir = "";
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "verification-ledger-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

test("an ask is kept across a restart with its first instant and the newest page, until it is cleared", async () => {
    const path = join(dir, "translator-verification.json");
    let clock = 1_000;
    const ledger = createVerificationLedger({ file: verificationLedgerFile(path), now: () => clock });

    expect(await ledger.want("a.json", PAGE)).toBe(true);
    clock = 2_000;
    expect(await ledger.want("a.json", NEWER)).toBe(false);

    const reopened = createVerificationLedger({ file: verificationLedgerFile(path) });
    expect(await reopened.awaiting()).toStrictEqual({ "a.json": { url: NEWER, since: 1_000 } });
    // Owner-only: each entry carries a sign-in continuation.
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    expect(await reopened.clear("a.json")).toBe(true);
    expect(await reopened.clear("a.json")).toBe(false);
    expect(await createVerificationLedger({ file: verificationLedgerFile(path) }).awaiting()).toStrictEqual({});
});

test("a ledger that cannot be read waits on nobody, and the next ask writes it again", async () => {
    const path = join(dir, "translator-verification.json");
    await Bun.write(path, "{ not json");
    const ledger = createVerificationLedger({ file: verificationLedgerFile(path) });

    expect(await ledger.awaiting()).toStrictEqual({});
    await ledger.want("a.json", PAGE);

    expect(JSON.parse(await readFile(path, "utf8"))).toStrictEqual({ "a.json": { url: PAGE, since: expect.any(Number) } });
});
