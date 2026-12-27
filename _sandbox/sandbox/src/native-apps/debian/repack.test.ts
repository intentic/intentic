import { arHeader, controlOf } from "./repack.js";

describe("controlOf", () => {
    test("keeps a package's own fields, and drops what dpkg says of an installed one", () => {
        const status = [
            "Package: discord",
            "Status: install ok installed",
            "Version: 1.0.177",
            "Conffiles:",
            " /etc/discord.conf 0123456789abcdef0123456789abcdef",
            " /etc/other.conf 0123456789abcdef0123456789abcdef",
            "Config-Version: 1.0.176",
            "Depends: libc6, libnss3 (>= 2:3.26)",
            "Description: Chat",
            " It says more here.",
            " .",
            "",
        ].join("\n");
        expect(controlOf(status)).toBe(
            "Package: discord\nVersion: 1.0.177\nDepends: libc6, libnss3 (>= 2:3.26)\nDescription: Chat\n It says more here.\n .\n",
        );
    });
});

describe("arHeader", () => {
    test("is the sixty bytes ar reads before each member", () => {
        const header = arHeader("data.tar.zst", 1_234_567).toString("latin1");
        expect(header).toHaveLength(60);
        expect(header.slice(0, 16).trimEnd()).toBe("data.tar.zst");
        expect(header.slice(48, 58).trimEnd()).toBe("1234567");
        expect(header.slice(58)).toBe("`\n");
    });
});
