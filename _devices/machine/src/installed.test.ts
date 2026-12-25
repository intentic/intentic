import { buildOf } from "./installed.js";

// Which build is installed, as opposed to which one is asking: a device could be updated and keep serving a months-old
// agent while every readable version agreed on the old number.
test.each([
    ["its own version while the file it started from is unchanged", "95:1700", { at: "95:1700", ours: true }, "1.233.0"],
    ["the file's once it was swapped under the running process", "96:1800", { at: "95:1700", ours: true }, "from the file"],
    ["the file's when this process is not the installed agent", "95:1700", { at: "95:1700", ours: false }, "from the file"],
    ["its own when nothing is installed", undefined, { at: undefined, ours: false }, "1.233.0"],
])("the installed build is %s", (_what, at, started, build) => {
    expect(buildOf(at, started, "1.233.0", () => "from the file")).toBe(build);
});
