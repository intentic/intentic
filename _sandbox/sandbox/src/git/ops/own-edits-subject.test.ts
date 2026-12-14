import { MAX_SUBJECT_LENGTH } from "./commit-message.js";
import { type EditedPath, ownEditsSubject } from "./own-edits-subject.js";

const edited = (path: string, change: EditedPath["change"] = "edited"): EditedPath => ({ path, change });

test("one file is named by what happened to it", () => {
    expect(ownEditsSubject([edited("index.html")])).toBe("Edit index.html");
    expect(ownEditsSubject([edited("site/blog/post.md", "added")])).toBe("Add site/blog/post.md");
    expect(ownEditsSubject([edited("old.txt", "deleted")])).toBe("Delete old.txt");
});

test("several files are named by the folder they share, or counted", () => {
    expect(ownEditsSubject([edited("site/blog/a.md"), edited("site/blog/b.md", "added"), edited("site/blog/drafts/c.md")])).toBe("Edit 3 files in site/blog");
    expect(ownEditsSubject([edited("site/blog/a.md", "added"), edited("site/blog/b.md", "added")])).toBe("Add 2 files in site/blog");
    expect(ownEditsSubject([edited("index.html"), edited("site/a.md")])).toBe("Your edits: 2 files");
    expect(ownEditsSubject([edited("docs/a.md"), edited("site/a.md"), edited("site/b.md")])).toBe("Your edits: 3 files");
    expect(ownEditsSubject([])).toBe("Your edits");
});

test("stays under the header ceiling, and goes through the commit-subject check", () => {
    const deep = `${"folder/".repeat(20)}page.html`;
    expect(ownEditsSubject([edited(deep)])).toBe("Edit page.html");
    expect(ownEditsSubject([edited(`${"folder/".repeat(20)}a.md`), edited(`${"folder/".repeat(20)}b.md`)])).toBe("Your edits: 2 files");
    expect(ownEditsSubject([edited(`${"x".repeat(200)}.md`)]).length).toBeLessThanOrEqual(MAX_SUBJECT_LENGTH);
    // A file name that reads as talk about the commit itself would be refused as a subject: one is built from the path.
    expect(ownEditsSubject([edited("the commit message.txt")])).toBe("chore: update the commit message.txt");
});
