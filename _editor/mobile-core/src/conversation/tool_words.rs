//! What a call is called for someone who does not write code: the act in plain words ("Reading a file", "Running
//! checks") rather than the tool's own name and arguments ("Bash cd /work && rg …"), as the web says it to a maker
//! (`lib/toolWords/toolWords.ts`). It never says more than it knows: a shell line it cannot place is "Running a task".

use crate::render::catalog as w;
use crate::render::words::{Arg, Word, said};
use crate::wire::transcript::ToolKind;

/// Programs that only look: for code, or at what a file or folder holds. A line made of these alone is "looking
/// through".
const LOOKING: [&str; 34] = [
    "iq", "grep", "rg", "ag", "ack", "find", "fd", "fdfind", "locate", "ls", "tree", "cat", "sed",
    "head", "tail", "less", "more", "bat", "awk", "wc", "stat", "file", "du", "pwd", "echo",
    "sort", "uniq", "cut", "jq", "diff", "readlink", "which", "test", "[",
];
/// Programs that run a project's own checks.
const CHECKING: [&str; 13] = [
    "vitest",
    "jest",
    "pytest",
    "tsc",
    "eslint",
    "oxlint",
    "biome",
    "prettier",
    "cargo",
    "go",
    "mocha",
    "playwright",
    "lsp",
];
/// Statements that only prepare the line for the ones after them.
const SETUP: [&str; 2] = ["cd", "export"];
const RUNNERS: [&str; 3] = ["bunx", "npx", "pnpx"];
const PACKAGE_MANAGERS: [&str; 11] = [
    "npm", "pnpm", "yarn", "bun", "pip", "pip3", "uv", "cargo", "apt", "apt-get", "brew",
];
const INSTALLS: [&str; 5] = ["install", "add", "i", "ci", "sync"];
const CHECKS: [&str; 6] = ["test", "lint", "typecheck", "check", "build", "tsc"];

/// The call as a short phrase. `named` puts a file's own name in it ("Reading app.ts"): the line of what an agent does
/// now wants it, a row that shows the path beside the phrase does not.
pub fn plain_words(
    name: &str,
    target: Option<&str>,
    category: Option<&ToolKind>,
    named: bool,
) -> String {
    let file = target.filter(|_| named).and_then(file_named);
    let word = word_of(name, target.unwrap_or(""), category, file.is_some());
    said(word, None, &[("file", Arg::S(file.unwrap_or("")))])
}

fn word_of(name: &str, target: &str, category: Option<&ToolKind>, file: bool) -> &'static Word {
    let read = if file {
        &w::CHAT_TOOL_WORDS_READ_NAMED
    } else {
        &w::CHAT_TOOL_WORDS_READ
    };
    let edit = if file {
        &w::CHAT_TOOL_WORDS_EDIT_NAMED
    } else {
        &w::CHAT_TOOL_WORDS_EDIT
    };
    let lower = name.to_ascii_lowercase();
    // Tools by their name; what is not here is placed by its shape, and then by its kind.
    match lower.as_str() {
        "bash" | "bashoutput" | "shell" | "run_command" => return command_word(target),
        "read" => return read,
        "edit" | "write" | "multiedit" | "notebookedit" => return edit,
        "grep" | "glob" | "ls" | "list" | "find" => return &w::CHAT_TOOL_WORDS_SEARCH,
        "websearch" => return &w::CHAT_TOOL_WORDS_WEB_SEARCH,
        "webfetch" => return &w::CHAT_TOOL_WORDS_WEB_PAGE,
        "agent" | "task" => return &w::CHAT_TOOL_WORDS_HELPER,
        "askuserquestion" => return &w::CHAT_TOOL_WORDS_ASK,
        "todowrite" | "taskcreate" | "taskupdate" | "tasklist" | "taskget" => {
            return &w::CHAT_TOOL_WORDS_PLAN;
        }
        "show page" | "ask on a page" => return &w::CHAT_TOOL_WORDS_PAGE,
        _ => {}
    }
    if lower.starts_with("browser ") {
        return &w::CHAT_TOOL_WORDS_BROWSER;
    }
    if lower.starts_with("mcp__subagents__") || lower.starts_with("mcp__custom-user-tools__") {
        return &w::CHAT_TOOL_WORDS_HELPER;
    }
    if lower.starts_with("mcp__") {
        return &w::CHAT_TOOL_WORDS_CONNECTED;
    }
    if lower.contains("search") {
        return &w::CHAT_TOOL_WORDS_SEARCH;
    }
    match category {
        Some(ToolKind::Execute) => command_word(target),
        Some(ToolKind::Read) => read,
        Some(ToolKind::Edit | ToolKind::Delete | ToolKind::Move) => edit,
        Some(ToolKind::Search) => &w::CHAT_TOOL_WORDS_SEARCH,
        Some(ToolKind::Fetch) => &w::CHAT_TOOL_WORDS_WEB_PAGE,
        _ => &w::CHAT_TOOL_WORDS_OTHER,
    }
}

/// What a shell line does, by the programs it starts.
fn command_word(line: &str) -> &'static Word {
    // `cd` only moves and `export` only sets the stage; neither says what the line did there.
    let statements: Vec<(&str, &str)> = line
        .split([';', '\n'])
        .flat_map(|part| part.split("&&"))
        .flat_map(|part| part.split("||"))
        .map(unwrapped)
        .filter(|statement| !statement.is_empty())
        .map(|statement| (statement, head_of(statement)))
        .filter(|(_, head)| !SETUP.contains(head))
        .collect();
    let manages = |head: &str| PACKAGE_MANAGERS.contains(&head);
    if statements.is_empty() {
        &w::CHAT_TOOL_WORDS_COMMAND
    } else if statements
        .iter()
        .any(|(statement, head)| manages(head) && names_any(statement, &INSTALLS))
    {
        &w::CHAT_TOOL_WORDS_INSTALL
    } else if statements.iter().any(|(statement, head)| {
        CHECKING.contains(head) || (manages(head) && names_any(statement, &CHECKS))
    }) {
        &w::CHAT_TOOL_WORDS_CHECKS
    } else if statements.iter().all(|(_, head)| LOOKING.contains(head)) {
        &w::CHAT_TOOL_WORDS_LOOK_THROUGH
    } else {
        &w::CHAT_TOOL_WORDS_COMMAND
    }
}

/// A statement without the brackets of a subshell or a group round it, which are no part of the program it starts.
fn unwrapped(statement: &str) -> &str {
    statement
        .trim()
        .trim_start_matches(['(', '{'])
        .trim_end_matches([')', '}'])
        .trim()
}

/// The program a statement starts: past what it sets for it (`CI=1 …`), without the path it was called by, and for a
/// runner (`npx tsc`) the program after it.
fn head_of(statement: &str) -> &str {
    let mut words = statement
        .split_ascii_whitespace()
        .filter(|word| !is_setting(word));
    let first = words.next().unwrap_or("");
    let word = if RUNNERS.contains(&first) {
        words.next().unwrap_or("")
    } else {
        first
    };
    word.rsplit('/').next().unwrap_or(word)
}

/// `NAME=value`, which a statement may open with.
fn is_setting(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty()
            && !name.starts_with(|c: char| c.is_ascii_digit())
            && name.chars().all(is_word)
    })
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// Whether one of `words` stands in `statement` as a word of its own.
fn names_any(statement: &str, words: &[&str]) -> bool {
    statement
        .split(|c| !is_word(c))
        .any(|word| words.contains(&word))
}

/// A file's own name, where `target` reads as a path and not as a sentence or a pattern; never the folders above it,
/// which are the part a reader of plain words has no use for.
fn file_named(target: &str) -> Option<&str> {
    let clean = target.trim();
    if clean.contains(|c: char| c.is_ascii_whitespace() || matches!(c, '*' | '?' | '{' | '}')) {
        return None;
    }
    let name = clean.split(['/', '\\']).rfind(|part| !part.is_empty())?;
    let extended = name.rsplit_once('.').is_some_and(|(_, extension)| {
        !extension.is_empty() && extension.chars().all(|c| c.is_ascii_alphanumeric())
    });
    (clean.contains('/') || extended).then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(name: &str, target: Option<&str>) -> String {
        plain_words(name, target, None, true)
    }

    // The words of `toolWords.test.ts`: the act, never the tool or the shell line.
    #[test]
    fn reads_a_shell_line_by_the_programs_it_starts() {
        for (line, words) in [
            (
                "cd /work/intentic/_editor/ui/src && cat components/countBadge.ts; rg -n \"small|size=\" -n components",
                "Looking through the project",
            ),
            ("cd /work && pnpm test src", "Running checks"),
            ("npx tsc --noEmit", "Running checks"),
            ("CI=1 ./node_modules/.bin/vitest run", "Running checks"),
            ("pnpm add left-pad", "Installing something"),
            // Past an `export` that only sets the PATH, and into a subshell.
            (
                "cd /work/intentic && export PATH=/opt/sandbox/heavy-shims:$PATH; (pnpm --filter @intentic/sandbox test registry 2>&1 | tail -5)",
                "Running checks",
            ),
            // Not guessed at, and never printed.
            (
                "./deploy.sh --prod && curl https://x.test",
                "Running a task",
            ),
            ("cd /work", "Running a task"),
            ("", "Running a task"),
        ] {
            assert_eq!(said("Bash", Some(line)), words, "{line}");
        }
        assert_eq!(said("Bash", None), "Running a task");
    }

    #[test]
    fn names_a_file_by_its_own_name_only_never_a_target_that_is_no_file() {
        for (name, target, words) in [
            ("Read", "/work/app/src/main.ts", "Reading main.ts"),
            ("Read", "main.ts", "Reading main.ts"),
            ("Read", "/work/app/", "Reading app"),
            ("Edit", "some words", "Editing a file"),
            ("Read", "src/*.ts", "Reading a file"),
            ("Read", "Makefile", "Reading a file"),
        ] {
            assert_eq!(said(name, Some(target)), words, "{target}");
        }
        // The row that shows the path beside the phrase leaves it out of it.
        assert_eq!(
            plain_words("Read", Some("/work/app/src/main.ts"), None, false),
            "Reading a file"
        );
    }

    #[test]
    fn places_a_tool_by_its_name_then_its_shape_then_its_kind() {
        for (name, words) in [
            ("Grep", "Searching the project"),
            ("WebSearch", "Searching the web"),
            ("WebFetch", "Reading a web page"),
            ("Browser click", "Using the browser"),
            ("Task", "Working with a helper"),
            ("mcp__subagents__wait", "Working with a helper"),
            ("mcp__linear__list_issues", "Using a connected tool"),
            ("TodoWrite", "Updating its to-do list"),
            ("Show page", "Showing you a page"),
            ("tool_search", "Searching the project"),
            ("Sleep", "Working on it"),
        ] {
            assert_eq!(said(name, None), words, "{name}");
        }
        let kind = |name, target, category| plain_words(name, target, Some(&category), true);
        assert_eq!(kind("sql", None, ToolKind::Execute), "Running a task");
        assert_eq!(
            kind("patch", Some("src/app.ts"), ToolKind::Delete),
            "Editing app.ts"
        );
        assert_eq!(kind("curl", None, ToolKind::Fetch), "Reading a web page");
    }
}
