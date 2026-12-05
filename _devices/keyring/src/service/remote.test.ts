import { PROBLEM_LEAD, WRONG_MASTER_PASSWORD } from "../consent/consent.js";
import { passphraseMessageOf, passphraseNoticeOf } from "./remote.js";

/* The passphrase box's words over the door: the service joins the problem, the request and a hint into one message (its
   call has no other fields), and the helper takes them apart again, so the box shows the request alone, the problem set
   apart, and what it asks for beside its field rather than as a second paragraph. */

test.each(["recovery-key", "master-password", "either"] as const)("a %s call comes apart into the request and what it asks for, the hint dropped", (asks) => {
    const notice = { title: "Turn on Windows Hello?", message: "From now on, Windows Hello unlocks Passwords on this computer.", asks };
    expect(passphraseNoticeOf(notice.title, passphraseMessageOf(notice))).toEqual(notice);
});

test("the problem leading a retry is set apart from the request", () => {
    const notice = { title: "Unlock Passwords?", message: "For 15 minutes.", problem: WRONG_MASTER_PASSWORD, asks: "master-password" } as const;
    expect(passphraseNoticeOf(notice.title, passphraseMessageOf(notice))).toEqual(notice);
});

test("a service a release behind is read too: its master-password hint, and a problem in its older words", () => {
    const message = `${PROBLEM_LEAD} Check your passphrase and try again. Your recovery key, the backup, works here too.\n\nUnlock it.\n\nType your master password for Passwords. Forgot it? Your recovery key works here too.`;
    expect(passphraseNoticeOf("t", message)).toMatchObject({ message: "Unlock it.", asks: "master-password", problem: expect.stringMatching(/^That did not open Passwords\./u) });
});

test("a message with no hint this helper knows is shown whole, as the recovery-key box", () => {
    expect(passphraseNoticeOf("t", "Something new.\n\nIn two paragraphs.")).toEqual({ title: "t", message: "Something new.\n\nIn two paragraphs.", asks: "recovery-key" });
});
