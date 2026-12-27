use super::whiteout::{Delete, Protected};

/* THE SWITCH-OVER, AS ONE SHELL SCRIPT RUN INSIDE THE CONTAINER.

By the time this runs, every new layer is already unpacked inside the container in a staging directory of its own
(`<stage>/<n>`, on the container's own filesystem), owners, modes, extended attributes and hard links as the image has
them: a full disk, an unreadable layer or a missing tool has stopped the apply before anything the sandbox uses changed.
What is left is quick and touches only names: for each layer in order, its deletions, then its files linked into place
with `cp -al --remove-destination`, which unlinks the old name and links the staged inode, so a program running from a
replaced file keeps its old copy until it exits and the next start gets the new one. A layer that turns a directory into
a file, or a file into a directory, has the old one taken away first, as Docker's own unpacking does.

The script prints a mark before each step. If it stops midway, the last mark says exactly how far it got: the layers
before it are in place whole, the one it names partly. The marker the daemon reads is written last, so a sandbox whose
apply did not finish keeps saying it runs the build it ran before.

PROGRAMS INSTALLED IN THE CONTAINER SINCE IT WAS MADE (2026-12-27). A layer that installed packages carries the whole of
dpkg's list as the build had it, and put in place as it is, it forgot every package installed here by hand: the program
still opened and could no longer be updated or removed. So the switch-over holds dpkg's own locks, waiting for an install
under way, and afterwards gives the list back the packages it lost whose files are still here. Both are perl, which every
Debian has; a container without it, or without dpkg, is switched over as before. */

/// The prefix of every progress line the script prints.
pub const MARK: &str = "@intentic-apply";

/// Where the container keeps what was applied to it, in its own filesystem: it lives exactly as long as the files a live
/// apply placed (both go when the container is recreated), so it can never outlive them. The daemon reads it
/// (sandbox-contract's LIVE_ENVIRONMENT_PATH).
pub const MARKER_PATH: &str = "/var/lib/intentic/live-environment.json";

/// The staging directories' common prefix, on the container's root filesystem, beside nothing the sandbox uses.
pub const STAGE_PREFIX: &str = "/.intentic-live-apply.";

/// Holds dpkg's two locks, taken as dpkg takes them, until nothing has the fifo it is given open any more: the shell that
/// opens it waits until they are held. Ten minutes in, it goes on without.
const HOLD_PACKAGES: &str = r#"my $until = time + 600; my $whole = pack("s s x4 q q i x4", 1, 0, 0, 0, 0); my @held; for my $at ("/var/lib/dpkg/lock-frontend", "/var/lib/dpkg/lock") { open(my $f, ">>", $at) or next; push @held, $f; select(undef, undef, undef, 0.2) until fcntl($f, 6, $whole) or time > $until; } open(my $go, "<", $ARGV[0]) or exit 1; <$go>;"#;

/// Gives dpkg's list back the packages of the list before (the first argument) that it lost and that are still installed.
const KEEP_PACKAGES: &str = r#"my ($was, $dir) = @ARGV; $/ = ""; my $named = sub { my ($p) = $_[0] =~ /^Package: *(\S+)/m; my ($a) = $_[0] =~ /^Architecture: *(\S+)/m; ($p // "", $a // "") }; open(my $new, "<", "$dir/status") or exit 0; my @new = <$new>; my %has = map { join(":", $named->($_)) => 1 } @new; open(my $old, "<", $was) or exit 0; my @kept = grep { my ($p, $a) = $named->($_); $p ne "" && !$has{"$p:$a"} && (-e "$dir/info/$p.list" || -e "$dir/info/$p:$a.list") } <$old>; exit 0 unless @kept; my $tmp = "$dir/status.intentic"; open(my $out, ">", $tmp) or die; print $out map { s/\n*\z/\n\n/r } @new, @kept; close($out) or die; chmod 0644, $tmp; rename($tmp, "$dir/status") or die;"#;

/// One layer's part of the switch-over: its deletions, in the layer's order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LayerPlan {
    pub deletes: Vec<Delete>,
}

/// `text` single-quoted for sh.
pub fn sq(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

/// `text` as a `find -path` pattern that matches only itself.
fn literal_pattern(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '*' | '?' | '[' | ']' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    sq(&out)
}

/// Removes what is under `dir` (absolute) and not mounted: each mounted path in `keep` and everything under it is left,
/// as are the directories leading down to it; everything else goes.
fn sparing(dir: &str, keep: &[String]) -> String {
    let keeps: Vec<String> = keep.iter().map(|k| format!("/{k}")).collect();
    let mut ancestors: Vec<String> = Vec::new();
    for kept in &keeps {
        let mut at = kept.as_str();
        while let Some(slash) = at.rfind('/') {
            at = &at[..slash];
            if at.len() <= dir.len() {
                break;
            }
            if !ancestors.iter().any(|a| a == at) {
                ancestors.push(at.to_string());
            }
        }
    }
    let either = |paths: &[String]| {
        paths
            .iter()
            .map(|p| format!("-path {}", literal_pattern(p)))
            .collect::<Vec<_>>()
            .join(" -o ")
    };
    let through = if ancestors.is_empty() {
        String::new()
    } else {
        format!("\\( {} \\) -o ", either(&ancestors))
    };
    format!(
        "find {} -mindepth 1 \\( {} \\) -prune -o {through}-prune -exec rm -rf --one-file-system -- {{}} +",
        sq(dir),
        either(&keeps)
    )
}

/// The shell lines for one deletion.
pub fn delete_lines(delete: &Delete, protected: &Protected) -> String {
    match delete {
        Delete::Remove(path) => {
            let at = sq(&format!("/{path}"));
            let keep = protected.under(path);
            if keep.is_empty() {
                format!("rm -rf --one-file-system -- {at}")
            } else {
                format!(
                    "if [ -d {at} ] && [ ! -L {at} ]; then {}; elif [ -e {at} ] || [ -L {at} ]; then rm -f -- {at}; fi",
                    sparing(&format!("/{path}"), &keep)
                )
            }
        }
        Delete::Clear(dir) => {
            let at = sq(&format!("/{dir}"));
            let keep = protected.under(dir);
            let clear = if keep.is_empty() {
                format!(
                    "find {at} -mindepth 1 -maxdepth 1 -exec rm -rf --one-file-system -- {{}} +"
                )
            } else {
                sparing(&format!("/{dir}"), &keep)
            };
            format!("if [ -d {at} ] && [ ! -L {at} ]; then {clear}; fi")
        }
    }
}

/// Takes away what stands in the way of a layer's entries changing type: a directory where the layer has a file, link or
/// device, and a file or symlink where it has a directory.
fn type_changes(staged: &str) -> String {
    let staged = sq(staged);
    [
        format!(
            "(cd {staged} && find . -mindepth 1 -type d -exec sh -c 'for p; do t=\"/${{p#./}}\"; if [ -L \"$t\" ] || {{ [ -e \"$t\" ] && [ ! -d \"$t\" ]; }}; then rm -f -- \"$t\"; fi; done' sh {{}} +)"
        ),
        format!(
            "(cd {staged} && find . -mindepth 1 ! -type d -exec sh -c 'for p; do t=\"/${{p#./}}\"; if [ -d \"$t\" ] && [ ! -L \"$t\" ]; then rm -rf --one-file-system -- \"$t\"; fi; done' sh {{}} +)"
        ),
    ]
    .join("\n")
}

/// The whole switch-over: `stage` the staging directory (layer `n` unpacked in `<stage>/<n>`, from 1), `layers` each
/// layer's deletions, `marker` the JSON the daemon reads, written last.
pub fn commit_script(
    stage: &str,
    layers: &[LayerPlan],
    protected: &Protected,
    marker: &str,
) -> String {
    let total = layers.len();
    let mut lines: Vec<String> = vec!["set -eu".to_string()];
    let (go, before) = (sq(&format!("{stage}/go")), sq(&format!("{stage}/packages")));
    lines.extend([
        "if command -v perl >/dev/null 2>&1 && [ -f /var/lib/dpkg/status ]; then".to_string(),
        format!(
            "echo {}",
            sq(&format!("{MARK} waiting for installs under way"))
        ),
        format!("mkfifo {go}"),
        format!(
            "{{ perl -e {} {go} || cat {go}; }} </dev/null >/dev/null 2>&1 &",
            sq(HOLD_PACKAGES)
        ),
        format!("exec 9> {go}"),
        format!("cp /var/lib/dpkg/status {before}"),
        "fi".to_string(),
    ]);
    for (index, layer) in layers.iter().enumerate() {
        let n = index + 1;
        lines.push(format!(
            "echo {}",
            sq(&format!(
                "{MARK} layer {n}/{total}: removing {} paths",
                layer.deletes.len()
            ))
        ));
        lines.extend(
            layer
                .deletes
                .iter()
                .map(|delete| delete_lines(delete, protected)),
        );
        let staged = format!("{stage}/{n}");
        lines.push(format!(
            "echo {}",
            sq(&format!("{MARK} layer {n}/{total}: placing files"))
        ));
        // The locks held are on the files that are here.
        lines.push(format!(
            "rm -f -- {} {}",
            sq(&format!("{staged}/var/lib/dpkg/lock")),
            sq(&format!("{staged}/var/lib/dpkg/lock-frontend"))
        ));
        lines.push(type_changes(&staged));
        lines.push(format!(
            "cp -a -l --remove-destination -- {} /",
            sq(&format!("{staged}/."))
        ));
        lines.push(format!(
            "echo {}",
            sq(&format!("{MARK} layer {n}/{total}: in place"))
        ));
    }
    lines.push(format!(
        "if [ -f {before} ]; then perl -e {} {before} /var/lib/dpkg || :; fi",
        sq(KEEP_PACKAGES)
    ));
    lines.push(format!("rm -rf --one-file-system -- {}", sq(stage)));
    let dir = MARKER_PATH.rsplit_once('/').map_or("/", |(dir, _)| dir);
    lines.push(format!("mkdir -p {}", sq(dir)));
    lines.push(format!(
        "printf '%s\\n' {} > {}",
        sq(marker),
        sq(&format!("{MARKER_PATH}.tmp"))
    ));
    lines.push(format!(
        "mv -f {} {}",
        sq(&format!("{MARKER_PATH}.tmp")),
        sq(MARKER_PATH)
    ));
    lines.push(format!("echo {}", sq(&format!("{MARK} done"))));
    let mut script = lines.join("\n");
    script.push('\n');
    script
}

/// What the switch-over's last mark says about how far it got, for the report when it stopped. Pure.
pub fn last_mark(stdout: &str) -> Option<String> {
    stdout
        .lines()
        .filter_map(|line| line.strip_prefix(MARK))
        .map(|rest| rest.trim().to_string())
        .next_back()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoting_survives_a_single_quote() {
        assert_eq!(sq("it's"), r"'it'\''s'");
    }

    #[test]
    fn a_plain_removal_and_a_plain_clear() {
        let protected = Protected::new([]);
        assert_eq!(
            delete_lines(&Delete::Remove("etc/old.conf".into()), &protected),
            "rm -rf --one-file-system -- '/etc/old.conf'"
        );
        assert_eq!(
            delete_lines(&Delete::Clear("opt/tool".into()), &protected),
            "if [ -d '/opt/tool' ] && [ ! -L '/opt/tool' ]; then find '/opt/tool' -mindepth 1 -maxdepth 1 -exec rm -rf --one-file-system -- {} +; fi"
        );
    }

    #[test]
    fn a_clear_above_a_mount_spares_it_and_the_way_down_to_it() {
        let protected = Protected::new(["/run/secrets/intentic-at-rest-key"]);
        let line = delete_lines(&Delete::Clear("run".into()), &protected);
        assert_eq!(
            line,
            "if [ -d '/run' ] && [ ! -L '/run' ]; then find '/run' -mindepth 1 \\( -path '/run/secrets/intentic-at-rest-key' \\) -prune -o \\( -path '/run/secrets' \\) -o -prune -exec rm -rf --one-file-system -- {} +; fi"
        );
    }

    #[test]
    fn a_removal_above_a_mount_keeps_it() {
        let protected = Protected::new(["/srv/data"]);
        let line = delete_lines(&Delete::Remove("srv".into()), &protected);
        assert!(line.starts_with("if [ -d '/srv' ]"), "{line}");
        assert!(
            line.contains("\\( -path '/srv/data' \\) -prune -o -prune -exec"),
            "{line}"
        );
    }

    #[test]
    fn patterns_match_only_themselves() {
        assert_eq!(literal_pattern("/a*b[c]"), r"'/a\*b\[c\]'");
    }

    #[test]
    fn the_script_runs_each_layer_in_order_and_writes_the_marker_last() {
        let protected = Protected::new([]);
        let layers = vec![
            LayerPlan {
                deletes: vec![Delete::Remove("a".into())],
            },
            LayerPlan { deletes: vec![] },
        ];
        let script = commit_script(
            "/.intentic-live-apply.1",
            &layers,
            &protected,
            r#"{"hash":"h"}"#,
        );
        let order = [
            "set -eu",
            "mkfifo '/.intentic-live-apply.1/go'",
            "exec 9> '/.intentic-live-apply.1/go'",
            "cp /var/lib/dpkg/status '/.intentic-live-apply.1/packages'",
            "layer 1/2: removing 1 paths",
            "rm -rf --one-file-system -- '/a'",
            "layer 1/2: placing files",
            "cp -a -l --remove-destination -- '/.intentic-live-apply.1/1/.' /",
            "layer 2/2: placing files",
            "cp -a -l --remove-destination -- '/.intentic-live-apply.1/2/.' /",
            "'/.intentic-live-apply.1/packages' /var/lib/dpkg || :",
            "rm -rf --one-file-system -- '/.intentic-live-apply.1'",
            r#"printf '%s\n' '{"hash":"h"}' > '/var/lib/intentic/live-environment.json.tmp'"#,
            "mv -f '/var/lib/intentic/live-environment.json.tmp' '/var/lib/intentic/live-environment.json'",
            "@intentic-apply done",
        ];
        let mut from = 0;
        for step in order {
            let at = script[from..]
                .find(step)
                .unwrap_or_else(|| panic!("{step} not after {from} in\n{script}"));
            from += at + step.len();
        }
    }

    #[test]
    fn the_last_mark_is_how_far_it_got() {
        let out = "@intentic-apply layer 1/2: removing 0 paths\n@intentic-apply layer 1/2: placing files\nnoise\n";
        assert_eq!(last_mark(out).as_deref(), Some("layer 1/2: placing files"));
        assert_eq!(last_mark("nothing"), None);
    }
}
