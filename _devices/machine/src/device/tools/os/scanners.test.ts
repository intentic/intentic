import { grantWith, saidBy } from "../../device-testing.js";
import type { IcRun } from "../ic-run.js";
import { scannersTools } from "./scanners.js";

// A scan writes a file of the machine's, so it is held to the folders it allows (settings.test.ts holds the switches, the
// contract's own test each argv).

// Judged as a new file's would be: nothing is there, and ic is a fake.
const FOLDER = "/srv/papers";

const scanning = (run: IcRun) => {
    const asked: { readonly args: readonly string[]; readonly input: string | undefined }[] = [];
    const tools = scannersTools({
        ic: async (args, { input }) => {
            asked.push({ args, input });
            return run;
        },
    });
    const call = async (name: string, args: object): Promise<string> => {
        const tool = tools.find((entry) => entry.name === name);
        return saidBy((await tool?.call(args, grantWith(["sandboxes"], { roots: FOLDER }))) ?? {});
    };
    return { asked, call };
};
const DONE = { done: { pages: 2, files: [`${FOLDER}/Lease (2).pdf`], problem: "jam" } };

test("a scan becomes a file in a folder the device allows, and answers with what it is called and what ended it", async () => {
    const ic = scanning({ code: 0, output: `asking the scanner…\n${JSON.stringify(DONE)}\nwarning: Paper is stuck in the scanner.\n` });
    expect(JSON.parse(await ic.call("os_scanners_scan", { to: `${FOLDER}/Lease.pdf`, source: "feeder" }))).toEqual(DONE);
    expect(ic.asked).toEqual([{ args: ["os", "scanners", "scan", "--json", "--source", "feeder", `--to=${FOLDER}/Lease.pdf`], input: undefined }]);
});

test("a scan to anywhere else, or to no kind of file there is, never reaches a scanner", async () => {
    const ic = scanning({ code: 0, output: JSON.stringify(DONE) });
    await expect(ic.call("os_scanners_scan", { to: "/etc/Lease.pdf" })).rejects.toThrow(/Refused to save a scan as "\/etc\/Lease.pdf": it is outside the folders/);
    expect(await ic.call("os_scanners_scan", { to: "Lease.pdf" })).toContain("a file's whole path");
    expect(await ic.call("os_scanners_scan", { to: `${FOLDER}/Lease.png` })).toContain("ends in .pdf or .jpg");
    expect(ic.asked).toEqual([]);
});

test("a scanner that wants a name and a password gets them on stdin, and is never a reason to ask for them in chat", async () => {
    const asks = scanning({ code: 9, output: "error: the scanner wants a name and a password; not hunter22" });
    await expect(asks.call("os_scanners_scan", { to: `${FOLDER}/a.pdf`, user: "ann", password: "hunter22" })).rejects.toThrow(
        /Do not ask the owner to paste them into chat.*not <the password>$/s,
    );
    expect(asks.asked[0]?.args).toContain("--user=ann");
    expect(asks.asked[0]?.args.join(" ")).not.toContain("hunter22");
    expect(asks.asked[0]?.input).toBe("hunter22");
    await expect(asks.call("os_scanners_show", { user: "ann" })).rejects.toThrow("`user` and `password` together");
});
