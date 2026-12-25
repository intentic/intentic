import { agentEntrant, agentPaneLine, forgetNamespaceEntry, type NamespaceEntryReference, nsenterArgv, nsenterPrefix, registerAgentDomainEntry, registerMountEntry, registerSandboxEntry } from "./namespace-entry.js";

const domain = { userNamespace: "/proc/412/ns/user", home: "/home/agent" };
const UNSET = ["env", "-u", "PWD", "-u", "OLDPWD"];

const live: NamespaceEntryReference[] = [];
const kept = (reference: NamespaceEntryReference): NamespaceEntryReference => {
    live.push(reference);
    return reference;
};
afterEach(() => live.splice(0).forEach(forgetNamespaceEntry));

// `--wdns` and the unset PWD are what keep an entrant out of the daemon's own /work.
test.each([
    ["mount-only", () => registerMountEntry(410), ["--mount=/proc/410/ns/mnt", "--wdns=/work/a b", "--", ...UNSET]],
    ["fenced", () => registerSandboxEntry(410, { uid: 1000, gid: 1001 }), [
        "--target=410", "--user", "--mount", "--pid", "--uts", "--ipc", "--setuid=1000", "--setgid=1001", "--wdns=/work/a b", "--", "setpriv", "--no-new-privs", ...UNSET,
    ]],
    ["agent domain", () => registerAgentDomainEntry(410, domain), [
        "--target=410", "--user=/proc/412/ns/user", "--mount", "--pid", "--setuid=0", "--setgid=0", "--wdns=/work/a b", "--", "setpriv", "--no-new-privs", ...UNSET,
        "HOME=/home/agent", "USER=agent", "LOGNAME=agent", "XDG_RUNTIME_DIR=/run/user/0",
    ]],
])("a %s entry joins all of its namespaces before its program runs, as argv and as a shell prefix", (_kind, register, args) => {
    const reference = kept(register());
    expect(nsenterArgv(reference, "/work/a b", "node", ["--", "an argument"])).toEqual({ command: "nsenter", args: [...args, "node", "--", "an argument"] });
    expect(nsenterPrefix(reference, "/work/a b").replaceAll("'", "").trim()).toBe(["nsenter", ...args].join(" "));
});

test("only a live domain reference is entered as the agent's", () => {
    expect(() => agentEntrant(kept(registerMountEntry(430)), "/work", "true", [])).toThrow("agent domain anchor 430 is not registered");
    expect(() => agentPaneLine(kept(registerSandboxEntry(431, { uid: 1000, gid: 1000 })), "/work", "true", [])).toThrow("agent domain anchor 431 is not registered");
    // An object that merely says the same pid is no reference.
    kept(registerAgentDomainEntry(432, domain));
    expect(() => nsenterArgv({ pid: 432 }, "/work", "true", [])).toThrow("reference is not registered");
});

test("changing what an entry was registered with changes nothing it authorizes", () => {
    const input = { ...domain };
    const reference = kept(registerAgentDomainEntry(470, input));
    input.userNamespace = "/proc/other/ns/user";
    expect(agentEntrant(reference, "/work", "true", []).args[1]).toBe("--user=/proc/412/ns/user");
});

test.each([
    ["mount-only", () => registerMountEntry(450)],
    ["fenced", () => registerSandboxEntry(450, { uid: 1000, gid: 1000 })],
    ["domain", () => registerAgentDomainEntry(450, domain)],
])("a %s anchor on a retired domain's PID revives nothing, and the old one's disposer cannot retire it", (kind, register) => {
    const old = kept(registerAgentDomainEntry(450, domain));
    expect(register).toThrow("already registered");
    forgetNamespaceEntry(old);
    // A bare PID never falls back to a root join of whatever holds it now.
    expect(() => nsenterArgv(450, "/work", "true", [])).toThrow("not registered");
    const fresh = kept(register());
    forgetNamespaceEntry(old);
    expect(() => nsenterArgv(old, "/work", "true", [])).toThrow("reference is not registered");
    expect(nsenterArgv(fresh, "/work", "true", []).command).toBe("nsenter");
    if (kind !== "domain") {
        expect(() => nsenterArgv(450, "/work", "true", [])).toThrow("not registered");
    }
    forgetNamespaceEntry(fresh);
    expect(() => nsenterArgv(fresh, "/work", "true", [])).toThrow("reference is not registered");
});
