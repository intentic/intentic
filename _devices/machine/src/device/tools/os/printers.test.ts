import { grantWith, saidBy } from "../../device-testing.js";
import type { IcRun } from "../ic-run.js";
import { printersTools } from "./printers.js";

// Printing is the one of these that reads a file of the machine's, so it is held to the folders it allows (settings.test.ts
// holds the switches, the contract's own test each argv).

// Judged as a new file's would be: nothing is there, and ic is a fake.
const FOLDER = "/srv/papers";

const printing = (run: IcRun) => {
    const asked: (readonly string[])[] = [];
    const inputs: (string | undefined)[] = [];
    const tools = printersTools({
        ic: async (args, { input }) => {
            asked.push(args);
            inputs.push(input);
            return run;
        },
    });
    const call = async (name: string, args: object): Promise<string> => {
        const tool = tools.find((entry) => entry.name === name);
        return saidBy((await tool?.call(args, grantWith(["sandboxes"], { roots: FOLDER }))) ?? {});
    };
    return { asked, inputs, call };
};
const JOB = { job: 14, printer: "hp-officejet-pro-9010" };

test("a file is printed the way it was asked, and answers with its job", async () => {
    const file = `${FOLDER}/-draft.pdf`;
    const ic = printing({ code: 0, output: `sending -draft.pdf\n${JSON.stringify(JOB)}\n` });
    expect(JSON.parse(await ic.call("os_printers_print", { file, copies: 2, sides: "long" }))).toEqual(JOB);
    expect(ic.asked).toEqual([["os", "printers", "print", "--json", "--copies", "2", "--sides", "long", "--", file]]);
});

test("a file outside the folders the device allows, or one named by no whole path, never reaches a printer", async () => {
    const ic = printing({ code: 0, output: JSON.stringify(JOB) });
    await expect(ic.call("os_printers_print", { file: "/etc/shadow" })).rejects.toThrow(/Refused to print "\/etc\/shadow": it is outside the folders/);
    expect(await ic.call("os_printers_print", { file: "a.pdf" })).toContain("a file's whole path");
    expect(ic.asked).toEqual([]);
});

test("a printer that is not there is said so, and any other refusal in ic's own words", async () => {
    const none = printing({ code: 8, output: "error: no printer is called laser" });
    await expect(none.call("os_printers_prefer", { id: "laser" })).rejects.toThrow(/has no such printer added.*error: no printer is called laser$/s);
    const refused = printing({ code: 1, output: "error: Brother HL-2030 is plugged in: unplug it first." });
    await expect(refused.call("os_printers_remove", { id: "brother-hl-2030" })).rejects.toThrow("Brother HL-2030 is plugged in: unplug it first.");
});

test("a printer that wants a name and a password gets them on stdin, and a refusal says where a person gives them", async () => {
    const asks = printing({ code: 9, output: "error: it did not take the password of ann" });
    await expect(asks.call("os_printers_add", { address: "192.168.1.40" })).rejects.toThrow(/Do not ask the owner to paste them into chat.*System settings ▸ Printers and scanners/s);
    await expect(asks.call("os_printers_sign_in", { id: "ricoh", user: "ann", password: "hunter22" })).rejects.toThrow(/refused the ones it got/);
    expect(asks.asked).toEqual([
        ["os", "printers", "add", "192.168.1.40", "--json"],
        ["os", "printers", "sign-in", "ricoh", "--user=ann", "--password-stdin", "--json"],
    ]);
    expect(asks.inputs).toEqual([undefined, "hunter22"]);
});
