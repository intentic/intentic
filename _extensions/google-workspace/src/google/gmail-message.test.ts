import { addressOf, attachmentsOf, bodyText, nameOf, replySubject, savedName, stripHtml } from "./gmail-message.js";

const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64url");

describe("bodyText", () => {
    it("prefers the plain-text part, however deep it sits", () => {
        expect(
            bodyText({
                mimeType: "multipart/mixed",
                parts: [
                    {
                        mimeType: "multipart/alternative",
                        parts: [
                            { mimeType: "text/plain", body: { data: b64("the plain one") } },
                            { mimeType: "text/html", body: { data: b64("<p>the html one</p>") } },
                        ],
                    },
                ],
            }),
        ).toBe("the plain one");
    });

    /* Html-only is not an edge case: it is most machine-sent mail, which is most of what an inbox triage command is pointed at. */
    it("falls back to stripped html when there is no plain part", () => {
        expect(bodyText({ mimeType: "text/html", body: { data: b64("<h1>Invoice</h1><p>Due <b>today</b></p>") } })).toBe("Invoice\nDue today");
    });

    it("does not mistake an attached text file for the body", () => {
        expect(
            bodyText({
                mimeType: "multipart/mixed",
                parts: [
                    { mimeType: "text/plain", body: { data: b64("read the attachment") } },
                    { mimeType: "text/plain", filename: "notes.txt", body: { data: b64("attached notes"), attachmentId: "a1" } },
                ],
            }),
        ).toBe("read the attachment");
    });

});

describe("stripHtml", () => {
    it.each([
        ["<style>p{color:red}</style><script>alert(1)</script><p>kept</p>", "kept"],
        ["<p>one</p><p>two &amp; three</p>", "one\ntwo & three"],
        // A paragraph gap stays one blank line, however much spacer markup a newsletter puts in it.
        ["<p>one</p><br><br><br>two", "one\n\ntwo"],
    ])("reads %s", (html, text) => {
        expect(stripHtml(html)).toBe(text);
    });
    // A paragraph end followed by a <br> is two breaks and reads as a paragraph gap; only a run of three or
    // more collapses, which is what keeps a newsletter's spacer markup from becoming a page of blank lines.
});

describe("attachmentsOf", () => {
    it("finds every part with a filename and a fetchable id", () => {
        expect(
            attachmentsOf({
                parts: [
                    { mimeType: "text/plain", body: { data: b64("hi") } },
                    { mimeType: "application/pdf", filename: "report.pdf", body: { attachmentId: "a1", size: 4096 } },
                    // Inline images carry a filename but no attachmentId when Gmail embeds the bytes.
                    { mimeType: "image/png", filename: "logo.png", body: { data: b64("x") } },
                ],
            }),
        ).toEqual([{ id: "a1", filename: "report.pdf", mimeType: "application/pdf", size: 4096 }]);
    });
});

describe("savedName", () => {
    const named = (filename: string) => savedName({ id: "ANGjdJ8x".repeat(40), filename, mimeType: "text/plain", size: 1 });

    it("never lets a sender's name climb out of the download folder", () => {
        expect(named("report Q3.pdf")).toBe("report Q3.pdf");
        expect(named("../../.bashrc")).toBe(".bashrc");
        expect(named("/etc/cron.d/job")).toBe("job");
        expect(named("..\\..\\AppData\\startup.bat")).toBe("startup.bat");
    });

    it("names an attachment whose name is all dots or nothing by its id, short enough to be a filename", () => {
        expect(named("..")).toBe("attachment-ANGjdJ8xANGjdJ8x");
        expect(named("docs/")).toBe("attachment-ANGjdJ8xANGjdJ8x");
    });
});

describe("headers", () => {
    it("pulls an address and a display name out of a From header", () => {
        expect(addressOf('"Ana Ruiz" <ana@x.com>')).toBe("ana@x.com");
        expect(nameOf('"Ana Ruiz" <ana@x.com>')).toBe("Ana Ruiz");
        expect(nameOf("ana@x.com")).toBe("ana@x.com");
        expect(addressOf("ana@x.com")).toBe("ana@x.com");
    });

    it("adds one Re: however many round trips a subject has been through", () => {
        expect(replySubject("Budget")).toBe("Re: Budget");
        expect(replySubject("Re: Budget")).toBe("Re: Budget");
        expect(replySubject("RE: Budget")).toBe("RE: Budget");
    });
});
