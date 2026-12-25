import { attachmentsOf, expungeMessage, flagsMessage, htmlText, mailMessage } from "./normalize.js";

const base = {
    capabilityId: "work",
    username: "me@example.com",
    mailbox: "INBOX",
    uidValidity: "111",
    uid: 7,
    envelope: {
        subject: "Hello",
        messageId: "<abc@mail>",
        from: [{ name: "Alice", address: "alice@example.com" }],
        to: [{ address: "ME@example.com" }],
        cc: [{ address: "bob@example.com" }],
    },
    internalDate: new Date("2026-07-17T10:00:00Z"),
    bodyStructure: undefined,
    text: "Hi there",
};

test("mailMessage maps an email to the listener envelope", () => {
    expect(mailMessage(base)).toEqual({
        provider: "imap",
        type: "message",
        id: "work:111:7",
        channelId: "INBOX",
        author: { id: "alice@example.com", name: "Alice" },
        content: "Subject: Hello\n\nHi there",
        mentioned: true,
        timestamp: "2026-07-17T10:00:00.000Z",
        // Nobody vouches for the From line here, so it is only a claim.
        parameters: [
            { name: "mail.claimed-address", value: "alice@example.com", what: "Mail address (not verified)", shown: "Alice <alice@example.com>", size: "one" },
            { name: "mail.claimed-domain", value: "example.com", what: "Mail domain (not verified)", size: "shared" },
        ],
        extra: { capabilityId: "work", uid: 7, messageId: "<abc@mail>", to: ["ME@example.com"], cc: ["bob@example.com"] },
    });
});

test("an address the mailbox's own provider vouches for is a sender; an event on the mailbox came in as nobody", () => {
    const headers = [{ name: "Authentication-Results", value: "mx.google.com; dmarc=pass header.from=example.com" }];
    expect(mailMessage({ ...base, receiver: "google", headers }).parameters?.map(({ name, value }) => `${name}=${value}`)).toEqual(["mail.address=alice@example.com", "mail.domain=example.com"]);
    expect(mailMessage({ ...base, envelope: undefined }).parameters).toEqual([]);
    expect(flagsMessage({ capabilityId: "work", username: "me@example.com", mailbox: "INBOX", uidValidity: "1", seq: 1, uid: 1, flags: [] }).parameters).toEqual([]);
});

test("mentioned only when the account address is in To: cc-only mail and host-style logins never set it", () => {
    const ccOnly = mailMessage({ ...base, envelope: { ...base.envelope, to: [{ address: "other@example.com" }] } });
    expect(ccOnly).not.toHaveProperty("mentioned");
    const hostLogin = mailMessage({ ...base, username: "me" });
    expect(hostLogin).not.toHaveProperty("mentioned");
});

test("author and subject degrade to placeholders on a bare envelope; no text ⇒ subject-only content", () => {
    const bare = mailMessage({ ...base, envelope: undefined, internalDate: undefined, text: undefined });
    expect(bare["author"]).toEqual({ id: "unknown", name: "unknown" });
    expect(bare["content"]).toBe("Subject: (no subject)");
    expect(Date.parse(bare["timestamp"] as string)).not.toBeNaN();
    const unnamed = mailMessage({ ...base, envelope: { from: [{ address: "a@b.c" }] } });
    expect(unnamed["author"]).toEqual({ id: "a@b.c", name: "a@b.c" });
});

test.each(["", " ", "\n", " ignored", "/"])("htmlText strips raw-text bodies with %j before the closing bracket", (suffix) => {
    expect(htmlText(`<style>hidden style</STYLE${suffix}><p>Visible</p><script>hidden script</SCRIPT${suffix}>`)).toBe("Visible");
});

test("htmlText keeps similarly named elements and does not end scripts at longer tag names", () => {
    expect(htmlText("<stylesheet>Keep style</stylesheet><scripture>Keep script</scripture>")).toBe("Keep style Keep script");
    expect(htmlText("<script>hidden</scripture>still hidden</script ><p>Visible</p>")).toBe("Visible");
});

// A stranger writes this HTML: each of these made the text take the square of its length, minutes for one mail.
test.each(["<style>", "<style ", "<", "<script></script "])("htmlText reads half a megabyte of %j in time with its length", (piece) => {
    const html = piece.repeat(Math.floor((512 * 1024) / piece.length));
    expect(htmlText(html).length).toBeLessThanOrEqual(html.length);
});

test("attachmentsOf walks nested multiparts, keeping named and attachment-disposed leaves", () => {
    const structure = {
        type: "multipart/mixed",
        childNodes: [
            { type: "multipart/alternative", childNodes: [{ type: "text/plain" }, { type: "text/html" }] },
            { type: "application/pdf", size: 999, disposition: "attachment", dispositionParameters: { filename: "report.pdf" } },
            { type: "image/png", disposition: "inline", parameters: { name: "shot.png" } },
            { type: "application/octet-stream", disposition: "ATTACHMENT" },
        ],
    };
    expect(attachmentsOf(structure)).toEqual([
        { filename: "report.pdf", contentType: "application/pdf", size: 999 },
        { filename: "shot.png", contentType: "image/png" },
        { filename: "unnamed", contentType: "application/octet-stream" },
    ]);
    const mail = mailMessage({ ...base, bodyStructure: structure });
    expect((mail["extra"] as Record<string, unknown>)["attachments"]).toHaveLength(3);
});

const box = { capabilityId: "work", username: "me", mailbox: "INBOX", uidValidity: "111" };

test("a flags or expunge event carries the uid only when the server sent one, never one made up", () => {
    const flagged = flagsMessage({ ...box, seq: 3, uid: 7, flags: ["\\Seen"] });
    expect(flagged.id).toMatch(/^work:111:flags:7:\d+$/);
    expect(flagged.extra).toEqual({ capabilityId: "work", seq: 3, uid: 7, flags: ["\\Seen"] });
    const bySeq = flagsMessage({ ...box, seq: 3, uid: undefined, flags: [] });
    expect(bySeq.id).toMatch(/^work:111:flags:seq3:\d+$/);
    expect(bySeq.extra).toEqual({ capabilityId: "work", seq: 3, flags: [] });
    expect(expungeMessage({ ...box, seq: 4, uid: undefined, vanished: false }).extra).toEqual({ capabilityId: "work", seq: 4, vanished: false });
    expect(expungeMessage({ ...box, seq: undefined, uid: 9, vanished: true }).extra).toEqual({ capabilityId: "work", uid: 9, vanished: true });
});
