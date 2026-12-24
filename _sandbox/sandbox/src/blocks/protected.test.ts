import type { AutomationRecord } from "../automations/automations-store.js";
import type { Services } from "../composition.js";
import { unstubbed } from "@intentic/testing";
import { worksHere } from "./protected.js";

const listening = (id: string, provider: string, ids: string[]) => ({ id, trigger: { kind: "listener", provider }, senders: { rules: [{ ids }], others: "drop" } }) as unknown as AutomationRecord;

const services = unstubbed<Services>("services", {
    ownerEmail: async () => "Owner@Acme.dev",
    members: unstubbed<Services["members"]>("members", { list: async () => [{ email: "sam@partner.example" }] as never }),
    automations: unstubbed<Services["automations"]>("automations", {
        list: async () => [listening("team-chat", "slack", ["U7"]), listening("triage", "forge", ["Octocat"]), listening("mailbox", "imap", ["boss@client.example"])],
    }),
});
const known = (name: string, value: string, shown?: string) => worksHere(services, { name, value, shown });

test("the owner and the members are known by their address, however it is written, and by the domain they are at", async () => {
    expect(await known("mail.address", "owner@acme.dev")).toBe("the owner of this sandbox");
    expect(await known("mail.claimed-address", "sam@partner.example")).toBe("a member of this sandbox");
    // Spam in a colleague's name must not shut every colleague out.
    expect(await known("mail.claimed-domain", "acme.dev")).toContain("at that domain");
    expect(await known("mail.domain", "partner.example")).toContain("at that domain");
    expect(await known("mail.domain", "best-links.example")).toBeUndefined();
});

test("whoever an automation has a rule for is known on the service that rule is about, a forge account by its login", async () => {
    expect(await known("slack.sender", "U7")).toContain("team-chat");
    expect(await known("discord.sender", "U7")).toBeUndefined();
    expect(await known("github.account", "583231", "octocat")).toContain("triage");
    expect(await known("github.account", "66", "mallory")).toBeUndefined();
    // A number nobody named a login for is nobody the rules know.
    expect(await known("github.account", "66")).toBeUndefined();
    expect(await known("google-workspace.sender", "boss@client.example")).toBeUndefined();
    expect(await known("mail.address", "boss@client.example")).toContain("mailbox");
});

test("a place, a network and a domain nobody here is at are nobody", async () => {
    expect(await known("github.repository", "acme/web")).toBeUndefined();
    expect(await known("web.network", "ab12")).toBeUndefined();
});
