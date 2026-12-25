import { mailHeadersOf, mailVerified, receivedFrom, receiverAt } from "./received-mail.js";

const results = (value: string) => [{ name: "Authentication-Results", value }];
const GMAIL_PASS = "mx.google.com; dkim=pass header.i=@acme.dev header.s=s1 header.b=AbC; spf=pass (google.com: domain of ada@acme.dev designates 1.2.3.4 as permitted sender) smtp.mailfrom=ada@acme.dev; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=acme.dev";

test("an address is vouched for where the receiving provider says the domain it is from passed", () => {
    expect(mailVerified("ada@acme.dev", "google", results(GMAIL_PASS))).toBe(true);
    expect(mailVerified("Ada@ACME.dev", "google", results(GMAIL_PASS))).toBe(true);
    expect(mailVerified("ada@acme.dev", "microsoft", results("spf=pass (sender IP is 1.2.3.4) smtp.mailfrom=acme.dev; dkim=none; dmarc=bestguesspass action=none header.from=acme.dev"))).toBe(true);
    // Signed by the wider domain it belongs to.
    expect(mailVerified("ada@mail.acme.dev", "google", results("mx.google.com; dkim=pass header.i=@acme.dev"))).toBe(true);
});

test("a colleague's address in a stranger's mail is only claimed, whatever else on it passed", () => {
    const strangers = "mx.google.com; dkim=pass header.i=@evil.example; spf=pass smtp.mailfrom=x@evil.example; dmarc=fail (p=NONE) header.from=acme.dev";
    expect(mailVerified("ada@acme.dev", "google", results(strangers))).toBe(false);
    expect(receivedFrom({ address: "ada@acme.dev" }, "google", results(strangers)).map(({ name }) => name)).toEqual(["mail.claimed-address", "mail.claimed-domain"]);
    // A wider or a look-alike domain vouches for nothing of its own.
    expect(mailVerified("ada@acme.dev", "google", results("mx.google.com; dkim=pass header.i=@mail.acme.dev"))).toBe(false);
    expect(mailVerified("ada@acme.dev", "google", results("mx.google.com; dkim=pass header.i=@notacme.dev"))).toBe(false);
});

test("a result the sender wrote is no result: below the provider's own, under another name, or inside a quoted mailbox", () => {
    const own = "mx.google.com; dkim=none; spf=softfail smtp.mailfrom=x@evil.example; dmarc=fail header.from=acme.dev";
    expect(mailVerified("ada@acme.dev", "google", [...results(own), ...results(GMAIL_PASS)])).toBe(false);
    expect(mailVerified("ada@acme.dev", "google", results("mail.evil.example; dmarc=pass header.from=acme.dev"))).toBe(false);
    expect(mailVerified("ada@acme.dev", "google", results(`mx.google.com; spf=pass smtp.mailfrom="x; dmarc=pass header.from=acme.dev"@evil.example`))).toBe(false);
    expect(mailVerified("ada@acme.dev", "google", results("mx.google.com; spf=fail (dmarc=pass header.from=acme.dev) smtp.mailfrom=x@evil.example"))).toBe(false);
});

test("a quote left open vouches for nothing after it, however many there are", () => {
    expect(mailVerified("ada@acme.dev", "google", results(`mx.google.com; spf=fail smtp.mailfrom="x; dmarc=pass header.from=acme.dev`))).toBe(false);
    expect(mailVerified("ada@acme.dev", "google", results(`mx.google.com; ${'\\"'.repeat(200_000)}\\`))).toBe(false);
});

test("a server nobody knows to write one on every mail vouches for nobody", () => {
    expect(receiverAt("imap.gmail.com")).toBe("google");
    expect(receiverAt("outlook.office365.com")).toBe("microsoft");
    expect(receiverAt("mail.acme.dev")).toBeUndefined();
    expect(receiverAt("imap.gmail.com.evil.example")).toBeUndefined();
    expect(mailVerified("ada@acme.dev", undefined, results(GMAIL_PASS))).toBe(false);
});

test("a mail sent inside one Microsoft 365 organisation is vouched for by Exchange itself", () => {
    const inside = [{ name: "X-MS-Exchange-Organization-AuthAs", value: "Internal" }];
    expect(mailVerified("ada@acme.dev", "microsoft", inside)).toBe(true);
    expect(mailVerified("ada@acme.dev", "google", inside)).toBe(false);
    expect(mailVerified("ada@acme.dev", "microsoft", [{ name: "X-MS-Exchange-Organization-AuthAs", value: "Anonymous" }])).toBe(false);
});

test("a raw mail's headers are read topmost first with folded lines joined, and never its body", () => {
    const raw = Buffer.from("Authentication-Results: mx.google.com;\r\n\tdmarc=pass header.from=acme.dev\r\nFrom: Ada <ada@acme.dev>\r\n\r\nAuthentication-Results: in the body\r\n");
    expect(mailHeadersOf(raw)).toEqual([
        { name: "Authentication-Results", value: "mx.google.com; dmarc=pass header.from=acme.dev" },
        { name: "From", value: "Ada <ada@acme.dev>" },
    ]);
    expect(mailVerified("ada@acme.dev", "google", mailHeadersOf(raw))).toBe(true);
});
