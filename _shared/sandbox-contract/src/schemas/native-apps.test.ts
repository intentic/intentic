import { AppFitSchema, ArchiveAnswerSchema } from "./native-apps.js";

const fit = (archive: { version?: string } | undefined) => {
    const input = {
        listing: "org.gnome.gitg",
        place: "sandbox",
        source: "debian",
        build: "linux",
        how: "Debian package",
        verdict: "untested",
    };
    if (archive === undefined) {
        return AppFitSchema.parse(input);
    }
    return AppFitSchema.parse({ ...input, archive });
};

test("a Debian archive fit keeps its version, and nothing about a run", () => {
    expect(fit({ version: "0.2.0-1" }).archive).toEqual({ version: "0.2.0-1" });
    expect(fit({}).archive).toEqual({});
    expect(fit(undefined).archive).toBeUndefined();
    expect(fit({ version: "0.2.0-1" }).checked).toBeUndefined();
    expect(fit({ version: "0.2.0-1" }).note).toBeUndefined();
});

test("an archive answer can say why Debian's list was not read", () => {
    expect(ArchiveAnswerSchema.parse({ hits: [], problem: "signature" }).problem).toBe("signature");
    expect(ArchiveAnswerSchema.parse({ hits: [] }).problem).toBeUndefined();
});
