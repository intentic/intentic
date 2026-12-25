import { exitControlPort, exitProxyPort } from "./exit-paths.js";
import { exitNodesLine, torrc } from "./tor.js";

// HOME decides where the generated torrc/data dir would land; a literal, not a temp dir, since torrc() is a pure
// function and nothing here touches the filesystem.
beforeEach(() => {
    process.env["HOME"] = "/tmp/exit-tor-home";
});

test("StrictNodes accompanies every country, always", () => {
    // Without StrictNodes, ExitNodes is only a preference; tor could leave from elsewhere and silently lie.
    expect(exitNodesLine("DE")).toBe("ExitNodes {de}\nStrictNodes 1\n");
    expect(exitNodesLine("de")).toBe("ExitNodes {de}\nStrictNodes 1\n");
    // No country requested means no constraint, faster and kinder to the volunteer network.
    expect(exitNodesLine(undefined)).toBe("");
});

test("an exit's tor listens on loopback only, on ports and files no other exit shares, and never relays for anybody", () => {
    const conf = torrc("berlin", "DE");
    expect(conf).toContain(`SocksPort 127.0.0.1:${exitProxyPort("berlin")}`);
    expect(conf).toContain(`ControlPort 127.0.0.1:${exitControlPort("berlin")}`);
    expect(conf).toContain("SocksPolicy accept 127.0.0.1/32");
    expect(conf).toContain("SocksPolicy reject *");
    // Cookie auth: nothing else in the container can drive this tor by connecting to its control port.
    expect(conf).toContain("CookieAuthentication 1");
    expect(conf).toContain("ClientOnly 1");
    // Two tors sharing a data directory or a control port take each other's commands.
    const own = (text: string): string[] => text.split("\n").filter((line) => /^(?:SocksPort|ControlPort|DataDirectory|CookieAuthFile) /.test(line));
    expect(own(conf)).toHaveLength(4);
    expect(own(torrc("osaka", "DE")).filter((line) => own(conf).includes(line))).toEqual([]);
});
