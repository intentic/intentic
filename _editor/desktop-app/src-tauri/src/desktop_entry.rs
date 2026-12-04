/* The Desktop Entry files this app writes into a Linux home folder (autostart.rs, link_handler.rs), and the reading of
 * the one its package installs. Pure: the callers read and write the files.
 *
 * Each written entry carries `TryExec=` naming the program it starts. The spec has a desktop ignore an entry whose
 * TryExec is not there, and GLib (every GNOME consumer, gnome-session's autostart among them), KDE and systemd's XDG
 * autostart generator all do. A package's removal stays out of home folders (linux/after-remove.sh), so this is what
 * keeps an entry left there from starting, or being offered as, a program that is gone. */

#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::path::{Path, PathBuf};

/// `program` as one quoted argument of an `Exec` value: what the spec says a quoted argument escapes, then the
/// backslash of the value itself, and `%` as `%%` so it is no field code. None for a path holding a control character,
/// which no line of the file can carry. Pure.
pub fn quoted_arg(program: &str) -> Option<String> {
    if program.is_empty() || program.chars().any(char::is_control) {
        return None;
    }
    let mut quoted = String::from("\"");
    for letter in program.chars() {
        match letter {
            // The quoting rule's backslash, then the string rule's for that backslash: `\\` in the file.
            '"' | '`' | '$' => {
                quoted.push_str("\\\\");
                quoted.push(letter);
            }
            '\\' => quoted.push_str("\\\\\\\\"),
            '%' => quoted.push_str("%%"),
            _ => quoted.push(letter),
        }
    }
    quoted.push('"');
    Some(quoted)
}

/// `path` as a string value (`TryExec`): no quoting, the backslash escaped, and a leading space as `\s` so the reader
/// does not trim it away. None where [`quoted_arg`] has none. Pure.
pub fn string_value(path: &str) -> Option<String> {
    if path.is_empty() || path.chars().any(char::is_control) {
        return None;
    }
    let escaped = path.replace('\\', "\\\\");
    Some(match escaped.strip_prefix(' ') {
        Some(rest) => format!("\\s{rest}"),
        None => escaped,
    })
}

/// The value of `key` in the file's `[Desktop Entry]` group, as written (no unescaping). Pure.
pub fn value<'a>(contents: &'a str, key: &str) -> Option<&'a str> {
    let mut in_group = false;
    for line in contents.lines() {
        let line = line.trim_start();
        if line.starts_with('[') {
            in_group = line.trim_end() == "[Desktop Entry]";
            continue;
        }
        if !in_group {
            continue;
        }
        if let Some((name, value)) = line.split_once('=') {
            if name.trim_end() == key {
                return Some(value.trim());
            }
        }
    }
    None
}

/// The program an `Exec` value starts: its first argument, unquoted as the spec says (string escapes first, then the
/// quoting rule's). None for an empty or unterminated one. Pure.
pub fn program(exec: &str) -> Option<String> {
    let mut letters = unescape_string(exec).into_iter().peekable();
    while letters.next_if(|letter| *letter == ' ').is_some() {}
    let mut out = String::new();
    if letters.next_if_eq(&'"').is_some() {
        loop {
            match letters.next()? {
                '"' => break,
                '\\' => out.push(letters.next()?),
                letter => out.push(letter),
            }
        }
    } else {
        for letter in letters.by_ref() {
            if letter == ' ' {
                break;
            }
            out.push(letter);
        }
    }
    (!out.is_empty()).then_some(out)
}

/// The string rule's escapes undone: `\s`, `\n`, `\t`, `\r` and `\\`. Pure.
fn unescape_string(value: &str) -> Vec<char> {
    let mut out = Vec::with_capacity(value.len());
    let mut letters = value.chars();
    while let Some(letter) = letters.next() {
        if letter != '\\' {
            out.push(letter);
            continue;
        }
        match letters.next() {
            Some('s') => out.push(' '),
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('r') => out.push('\r'),
            Some('\\') => out.push('\\'),
            Some(other) => {
                // Not a string escape: the backslash stays for the quoting rule (`\"` inside quotes).
                out.push('\\');
                out.push(other);
            }
            None => out.push('\\'),
        }
    }
    out
}

/// Where `program` is: itself when it names a path, else the first `$PATH` folder holding it, as a desktop runs it.
/// Pure but for asking whether each candidate is a file.
pub fn resolve(program: &str, path_var: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    if program.contains('/') {
        let path = PathBuf::from(program);
        return path.is_file().then_some(path);
    }
    std::env::split_paths(path_var?)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(program))
        .find(|candidate| candidate.is_file())
}

/// Whether the entry's program, by `TryExec` and then `Exec`, is still there: a desktop starts or offers it. An entry
/// naming neither is taken as present, as a desktop would take it.
pub fn program_present(contents: &str, path_var: Option<&std::ffi::OsStr>) -> bool {
    let try_exec = value(contents, "TryExec")
        .filter(|value| !value.is_empty())
        .map(|value| unescape_string(value).into_iter().collect::<String>());
    let program = try_exec.or_else(|| value(contents, "Exec").and_then(program));
    program.is_none_or(|program| resolve(&program, path_var).is_some())
}

/// The same file, whatever the path says on the way (a symlink, `..`): the comparison a desktop entry's program and
/// this process's own executable are made by.
pub fn same_file(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_is_quoted_and_escaped_as_one_exec_argument() {
        assert_eq!(
            quoted_arg("/home/ann/Apps/Intentic 1.2.AppImage").as_deref(),
            Some(r#""/home/ann/Apps/Intentic 1.2.AppImage""#)
        );
        assert_eq!(
            quoted_arg(r#"/opt/a"b$c`d\e%f"#).as_deref(),
            Some(r#""/opt/a\\"b\\$c\\`d\\\\e%%f""#)
        );
        assert_eq!(quoted_arg("/opt/two\nlines"), None);
        assert_eq!(quoted_arg(""), None);
    }

    /// What `quoted_arg` writes, `program` reads back: the round trip a repair at launch depends on.
    #[test]
    fn the_program_of_an_exec_value_is_read_back_unquoted() {
        for path in [
            "/usr/bin/intentic-desktop",
            "/home/ann/Apps/Intentic 1.2.AppImage",
            r#"/opt/a"b$c`d\e%f"#,
        ] {
            let exec = format!("{} --background", quoted_arg(path).unwrap());
            // The `%%` is the field-code rule, which a desktop undoes after unquoting; no path here keeps one.
            assert_eq!(
                program(&exec).map(|found| found.replace("%%", "%")),
                Some(path.to_string()),
                "{exec}"
            );
        }
        assert_eq!(
            program("intentic-desktop %U").as_deref(),
            Some("intentic-desktop")
        );
        assert_eq!(program(r#""/opt/unterminated"#), None);
        assert_eq!(program("   "), None);
    }

    #[test]
    fn a_try_exec_value_is_the_path_with_its_string_escapes() {
        assert_eq!(
            string_value("/home/ann/My Apps/Intentic.AppImage").as_deref(),
            Some("/home/ann/My Apps/Intentic.AppImage")
        );
        assert_eq!(string_value(r"/opt/a\b").as_deref(), Some(r"/opt/a\\b"));
        assert_eq!(string_value(" lead").as_deref(), Some(r"\slead"));
        assert_eq!(string_value("a\nb"), None);
    }

    #[test]
    fn a_value_is_read_from_the_desktop_entry_group_only() {
        let file = "# x\n[Desktop Action new]\nExec=other\n[Desktop Entry]\nName=Intentic\nExec = intentic-desktop %U\n";
        assert_eq!(value(file, "Exec"), Some("intentic-desktop %U"));
        assert_eq!(value(file, "Name"), Some("Intentic"));
        assert_eq!(value(file, "MimeType"), None);
    }

    #[test]
    fn an_entry_whose_program_is_gone_is_told_from_one_still_there() {
        let dir = std::env::temp_dir().join(format!("intentic-entry-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let there = dir.join("intentic-desktop");
        std::fs::write(&there, "").unwrap();
        let path_var = std::ffi::OsString::from(dir.as_os_str());
        let gone = dir.join("gone");

        let entry = |try_exec: Option<&Path>, exec: &str| {
            let mut file = String::from("[Desktop Entry]\nType=Application\n");
            if let Some(path) = try_exec {
                file.push_str(&format!("TryExec={}\n", path.display()));
            }
            file.push_str(&format!("Exec={exec}\n"));
            file
        };
        assert!(program_present(&entry(Some(&there), "x"), Some(&path_var)));
        assert!(!program_present(
            &entry(Some(&gone), &format!("\"{}\"", there.display())),
            Some(&path_var)
        ));
        // Without a TryExec, Exec's program decides, looked for on PATH when it names no folder.
        assert!(program_present(
            &entry(None, "intentic-desktop %U"),
            Some(&path_var)
        ));
        assert!(!program_present(
            &entry(None, &format!("\"{}\" --background", gone.display())),
            Some(&path_var)
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
