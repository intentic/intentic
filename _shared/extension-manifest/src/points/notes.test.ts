import { ExtensionManifestSchema } from "../manifest.js";
import { NotesContributionSchema } from "./notes.js";

const problems = (contributes: object): string[] =>
    ExtensionManifestSchema.safeParse({ publisher: "acme", name: "handbook", version: "1.0.0", engines: { intentic: "^2.94.0" }, contributes }).error?.issues.map(
        (issue) => issue.message,
    ) ?? [];

test("a notes folder stays inside the workspace and names a folder, not a path to one", () => {
    const folder = (value: string): boolean => NotesContributionSchema.safeParse({ folder: value }).success;
    expect(["knowledge", "docs/handbook"].map(folder)).toEqual([true, true]);
    expect(["", "/etc", "../other", "docs/../..", "./docs", "knowledge/"].map(folder)).toEqual([false, false, false, false, false, false]);
});

test("the setting that points the notes elsewhere is a string setting of the extension's own", () => {
    const notes = { folder: "knowledge", setting: "folder" };
    const setting = (type: string) => ({ key: "folder", type, title: "Folder" });
    expect(problems({ notes, settings: [setting("string")] })).toEqual([]);
    expect(problems({ notes })).toEqual(['"folder" is not one of this extension\'s own string settings']);
    expect(problems({ notes, settings: [setting("boolean")] })).toEqual(['"folder" is not one of this extension\'s own string settings']);
});
