/* A live apply done for real, on a throwaway container this test starts and removes: a base image, a build of it with
layers added (a file added with an owner, setuid mode, a hard link and a symlink; a file deleted; a directory removed and
made again; a layer carrying an opaque-directory marker; a nested deletion; a directory turned into a file and a file into a directory; a file written where the container
has a mount; an `ENV`), the container started from the base with a tmpfs on that mount, the new layers put in place, and
its files compared with a fresh container of the new build. Needs Docker and the local `debian:trixie` image; run with
`cargo test live_apply_end_to_end -- --ignored`. Never touches a sandbox. */

use std::path::Path;
use std::process::Command;

use super::{decide::Image, inspect_image, put_in_place};
use crate::logfile::Log;

fn docker(args: &[&str]) -> String {
    let out = Command::new("docker")
        .args(args)
        .output()
        .expect("docker runs");
    assert!(
        out.status.success(),
        "docker {}: {}",
        args.join(" "),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn build(dir: &Path, dockerfile: &str, tag: &str, zstd: bool) {
    std::fs::write(dir.join("Dockerfile"), dockerfile).unwrap();
    let context = dir.to_string_lossy().to_string();
    let output = format!(
        "type=image,name={tag},oci-mediatypes=true,compression=zstd,force-compression=true"
    );
    let mut args = vec!["buildx", "build", "-q"];
    if zstd {
        args.extend_from_slice(&["--output", &output]);
    } else {
        args.extend_from_slice(&["-t", tag]);
    }
    args.push(&context);
    docker(&args);
}

/// Makes and installs a package with nothing in it but one file, as `name`.
fn install(name: &str) -> String {
    format!(
        "mkdir -p /tmp/{name}/DEBIAN /tmp/{name}/opt && chmod 755 /tmp/{name}/DEBIAN && printf 'Package: {name}\\nVersion: 1\\nArchitecture: all\\nMaintainer: t\\nDescription: t\\n' > /tmp/{name}/DEBIAN/control \
         && echo {name} > /tmp/{name}/opt/{name} && dpkg-deb -b /tmp/{name} /tmp/{name}.deb >/dev/null && dpkg -i /tmp/{name}.deb >/dev/null && rm -r /tmp/{name} /tmp/{name}.deb"
    )
}

const LISTING: &str = "cd / && find data opq opq2 deep typ vol -printf '%p %y %m %U:%G %s %l\\n' 2>/dev/null | sort; \
    md5sum data/new data/keep opq/fresh opq2/fresh2 deep/a/b/d typ/was-dir typ/was-file/in 2>&1; \
    [ \"$(stat -c %i data/new)\" = \"$(stat -c %i data/new-hardlink)\" ] && echo hardlinked";

struct Cleanup(Vec<String>, Vec<String>);

impl Drop for Cleanup {
    fn drop(&mut self) {
        for container in &self.0 {
            let _ = Command::new("docker")
                .args(["rm", "-f", container])
                .output();
        }
        for image in &self.1 {
            let _ = Command::new("docker").args(["rmi", "-f", image]).output();
        }
    }
}

fn round(zstd: bool) {
    let id = format!(
        "{}-{}",
        std::process::id(),
        if zstd { "zstd" } else { "gzip" }
    );
    let base_tag = format!("ic-live-apply-e2e-base:{id}");
    let new_tag = format!("ic-live-apply-e2e-new:{id}");
    let live = format!("ic-live-apply-e2e-live-{id}");
    let fresh = format!("ic-live-apply-e2e-fresh-{id}");
    let _cleanup = Cleanup(
        vec![live.clone(), fresh.clone()],
        vec![new_tag.clone(), base_tag.clone()],
    );
    let home = tempfile::tempdir().unwrap();
    std::env::set_var("INTENTIC_HOME", home.path());

    let context = tempfile::tempdir().unwrap();
    std::fs::copy("/usr/bin/zstd", context.path().join("zstd"))
        .expect("this test needs zstd on the machine running it");
    std::fs::copy(
        "/lib/x86_64-linux-gnu/libxxhash.so.0",
        context.path().join("libxxhash.so.0"),
    )
    .unwrap();
    // BuildKit writes a directory removed and made again as one whiteout per old entry; a layer carrying the opaque
    // marker itself is made by copying it in, which Docker reads as the marker when it unpacks the image.
    std::fs::create_dir_all(context.path().join("opq2")).unwrap();
    std::fs::write(context.path().join("opq2/.wh..wh..opq"), "").unwrap();
    std::fs::write(context.path().join("opq2/fresh2"), "fresh2\n").unwrap();
    build(
        context.path(),
        "FROM debian:trixie\n\
         COPY zstd /usr/bin/zstd\n\
         COPY libxxhash.so.0 /usr/lib/x86_64-linux-gnu/libxxhash.so.0\n\
         RUN mkdir -p /data /opq/sub /opq2/sub /deep/a/b /typ/was-dir /vol && echo keep > /data/keep && echo gone > /data/gone \
             && echo old1 > /opq/old1 && echo old2 > /opq/sub/old2 && echo a > /opq2/old-a && echo b > /opq2/sub/old-b && echo c > /deep/a/b/c && echo d > /deep/a/b/d \
             && echo x > /typ/was-dir/x && echo f > /typ/was-file && echo base > /vol/base.txt\n",
        &base_tag,
        zstd,
    );
    let base_id = docker(&["image", "inspect", "--format", "{{.Id}}", &base_tag])
        .trim()
        .to_string();
    build(
        context.path(),
        &format!(
            "FROM {base_tag}\n\
             RUN echo new > /data/new && chown 1234:5678 /data/new && chmod 4755 /data/new && ln /data/new /data/new-hardlink \
                 && ln -s new /data/new-symlink && rm /data/gone\n\
             RUN rm -rf /opq && mkdir /opq && echo fresh > /opq/fresh\n\
             RUN rm /deep/a/b/c && rm -rf /typ/was-dir && echo nowfile > /typ/was-dir && rm /typ/was-file \
                 && mkdir /typ/was-file && echo inside > /typ/was-file/in\n\
             RUN echo shadowed > /vol/shadow.txt\n\
             COPY opq2/ /opq2/\n\
             RUN {}\n\
             ENV LIVE_APPLY_E2E=yes\n",
            install("from-the-build")
        ),
        &new_tag,
        zstd,
    );

    docker(&[
        "run",
        "-d",
        "--name",
        &live,
        "--mount",
        "type=tmpfs,destination=/vol",
        &base_tag,
        "sleep",
        "infinity",
    ]);
    docker(&["exec", &live, "sh", "-c", "echo mine > /vol/keepme"]);
    // Installed here by hand, one before the apply and one that is under way as it begins: dpkg is held at its postinst.
    docker(&["exec", &live, "sh", "-c", &install("by-hand")]);
    let slow = "mkdir -p /tmp/slow/DEBIAN && chmod 755 /tmp/slow/DEBIAN && printf 'Package: under-way\\nVersion: 1\\nArchitecture: all\\nMaintainer: t\\nDescription: t\\n' > /tmp/slow/DEBIAN/control \
        && printf '#!/bin/sh\\nsleep 20\\n' > /tmp/slow/DEBIAN/postinst && chmod 755 /tmp/slow/DEBIAN/postinst && dpkg-deb -b /tmp/slow /tmp/slow.deb >/dev/null && touch /tmp/ready && dpkg -i /tmp/slow.deb";
    docker(&["exec", "-d", &live, "sh", "-c", slow]);
    docker(&[
        "exec",
        &live,
        "sh",
        "-c",
        "until [ -e /tmp/ready ]; do sleep 0.1; done; sleep 1",
    ]);
    docker(&["run", "-d", "--name", &fresh, &new_tag, "sleep", "infinity"]);

    let running: Image = inspect_image(&base_id).unwrap();
    let new: Image = inspect_image(&new_tag).unwrap();
    assert!(matches!(
        super::decide::decide(&running, &new, &[], &[]),
        super::decide::Verdict::Apply { ref layers } if layers.len() == 6
    ));
    let log = Log::create_named("recreate", "recreate-apply-e2e").unwrap();
    let marker = r#"{"format":1,"hash":"e2e","env":{"LIVE_APPLY_E2E":"yes"}}"#;
    let placed = put_in_place(&live, &new_tag, &new, running.layers.len(), marker, &log)
        .unwrap_or_else(|failed| {
            panic!(
                "{failed:?}; log: {}",
                std::fs::read_to_string(&log.path).unwrap_or_default()
            )
        });
    assert!(placed.placed > 0);
    // The mount's own directory entry and the file under it are left alone.
    assert_eq!(
        placed.skipped_examples,
        vec!["/vol", "/vol/shadow.txt"],
        "{placed:?}"
    );

    let ours = docker(&["exec", &live, "sh", "-c", LISTING]);
    let theirs = docker(&["exec", &fresh, "sh", "-c", LISTING]);
    // The mount: the live container keeps its own tmpfs (and what was written there), the image's file never lands in it.
    let without_vol = |text: &str| {
        text.lines()
            .filter(|line| !line.starts_with("vol"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    assert_eq!(
        without_vol(&ours),
        without_vol(&theirs),
        "live:\n{ours}\nfresh:\n{theirs}"
    );
    assert!(ours.contains("vol/keepme"), "{ours}");
    assert!(!ours.contains("vol/shadow.txt"), "{ours}");
    assert!(ours.contains("hardlinked"), "{ours}");
    assert!(ours.contains("data/new f 4755 1234:5678"), "{ours}");
    assert!(
        !ours.contains("data/gone")
            && !ours.contains("opq/old1")
            && !ours.contains("opq/sub")
            && !ours.contains("deep/a/b/c ")
    );
    assert!(
        ours.contains("opq2/fresh2") && !ours.contains("opq2/old-a") && !ours.contains("opq2/sub"),
        "{ours}"
    );
    let packages = docker(&[
        "exec",
        &live,
        "dpkg-query",
        "-W",
        "-f",
        "${Package} ${Status}\\n",
        "by-hand",
        "under-way",
        "from-the-build",
    ]);
    assert_eq!(
        packages
            .lines()
            .filter(|line| line.ends_with("install ok installed"))
            .count(),
        3,
        "{packages}"
    );
    docker(&[
        "exec",
        &live,
        "sh",
        "-c",
        "dpkg --audit && dpkg -r by-hand && [ ! -e /opt/by-hand ]",
    ]);
    let said = docker(&["exec", &live, "cat", super::commit::MARKER_PATH]);
    assert!(said.contains("LIVE_APPLY_E2E"), "{said}");
    let leftovers = docker(&[
        "exec",
        &live,
        "sh",
        "-c",
        "ls -d /.intentic-live-apply.* 2>/dev/null || true",
    ]);
    assert!(
        leftovers.trim().is_empty(),
        "staging left behind: {leftovers}"
    );
}

#[test]
#[ignore = "needs Docker and debian:trixie: cargo test live_apply_end_to_end -- --ignored"]
fn live_apply_end_to_end() {
    crate::world::use_the_real_docker();
    round(true);
    round(false);
}
