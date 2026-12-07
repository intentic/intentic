use crate::docker::Streamed;
use crate::util::Result;

/* A BUILD THAT FAILED ON THE NETWORK IS RUN AGAIN.

An environment's recipe downloads as it builds: apt packages, release zips, toolchains. A mirror that refuses one
connection ended the whole rebuild: on rog, 2026-12-04, `apt-get install htop` met "Could not connect to
debian.map.fastlydns.net:80 ... Connection refused" from a Fastly edge that answered again a minute later, and the dev
rebuild stopped with the sandbox untouched. apt's own retries (three, seconds apart) had already spent themselves.

Running the same build again is cheap: BuildKit keeps every step that finished, so a second run starts at the step that
broke. So a build whose last words read as the network failing is run again after a wait long enough for an edge or a
resolver to come back, up to [`BUILD_ATTEMPTS`] in all. Anything else (a typo in the recipe, a package that does not
exist, a checksum that does not match) fails the same way every time and stops at once. So does an engine docker cannot
reach: every attempt asks the same engine that is not there. */

/// Runs a build gets in all when each one fails on the network.
pub(crate) const BUILD_ATTEMPTS: u32 = 3;

/// The wait before run `attempt + 1`, in seconds: long enough for a refusing edge or a resolver to come back.
fn backoff(attempt: u32) -> u64 {
    match attempt {
        1 => 15,
        _ => 45,
    }
}

/// Words a build's tail carries when a download broke on the network rather than on the recipe, lowercased: apt's,
/// curl's, git's, Go's (BuildKit fetching a base or a cache), and the gateways' own statuses.
const NETWORK_WORDS: &[&str] = &[
    // apt
    "could not connect to",
    "unable to connect to",
    "temporary failure resolving",
    "hash sum mismatch",
    // curl
    "could not resolve host",
    "failed to connect to",
    "operation timed out",
    "recv failure",
    "transfer closed with",
    "ssl_connect",
    // git
    "rpc failed",
    "early eof",
    // sockets and resolvers, in any tool's wording
    "connection refused",
    "connection reset by peer",
    "connection timed out",
    "temporary failure in name resolution",
    "network is unreachable",
    "no route to host",
    "i/o timeout",
    "tls handshake timeout",
    "unexpected eof",
    // gateways in front of a mirror or a release host
    "502 bad gateway",
    "503 service unavailable",
    "504 gateway timeout",
];

/// Whether a failed build's tail reads as the network failing it, so the same build may pass on another run. An engine
/// docker cannot reach also says "connection refused", and is not this. Pure.
pub(crate) fn network_blip(said: &str) -> bool {
    if intentic_docker_host::refusal::unreachable(said) {
        return false;
    }
    let lower = said.to_ascii_lowercase();
    NETWORK_WORDS.iter().any(|words| lower.contains(words))
}

/// Runs `once` until it builds, fails on something other than the network, or has had [`BUILD_ATTEMPTS`] runs, with
/// `wait` between runs. Returns the last run's answer, so the caller reports the failure it ended on. `once` and `wait`
/// are the two things it does to the machine, so a test can count them.
pub(crate) fn retrying(
    once: &mut dyn FnMut() -> Result<Streamed>,
    wait: &mut dyn FnMut(u64),
) -> Result<Streamed> {
    let mut attempt = 0;
    // allow(product-polling): retry backoff after a build the network broke, BUILD_ATTEMPTS at most.
    loop {
        attempt += 1;
        let built = once()?;
        if built.ok || attempt >= BUILD_ATTEMPTS || !network_blip(&built.said) {
            return Ok(built);
        }
        let seconds = backoff(attempt);
        crate::ui::warn(&format!(
            "the build failed on the network (a download was refused or timed out). Retrying in {seconds}s, from the step that broke (attempt {} of {BUILD_ATTEMPTS})…",
            attempt + 1
        ));
        wait(seconds);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The tail of the rebuild that stopped on rog, 2026-12-04, trimmed to what reaches `said`.
    const APT_REFUSED: &str = "9.433 Err:1 http://deb.debian.org/debian trixie/main amd64 htop amd64 3.4.1-5
9.433   Could not connect to debian.map.fastlydns.net:80 (151.101.6.132). - connect (111: Connection refused) Unable to connect to deb.debian.org:http:
9.436 E: Failed to fetch http://deb.debian.org/debian/pool/main/h/htop/htop_3.4.1-5_amd64.deb  Unable to connect to deb.debian.org:http:
ERROR: failed to build: failed to solve: process \"/bin/sh -c apt-get update && apt-get install -y --no-install-recommends htop\" did not complete successfully: exit code: 100";

    const NO_SUCH_PACKAGE: &str = "0.912 E: Unable to locate package htopp
ERROR: failed to build: failed to solve: process \"/bin/sh -c apt-get install -y htopp\" did not complete successfully: exit code: 100";

    const ENGINE_GONE: &str = "ERROR: Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?";

    fn failed(said: &str) -> Streamed {
        Streamed {
            ok: false,
            said: said.to_string(),
        }
    }

    fn run(answers: Vec<Streamed>) -> (Streamed, usize, Vec<u64>) {
        let mut answers = answers.into_iter();
        let mut runs = 0;
        let mut waits = Vec::new();
        let ended = retrying(
            &mut || {
                runs += 1;
                Ok(answers
                    .next()
                    .expect("the loop asked for more runs than scripted"))
            },
            &mut |seconds| waits.push(seconds),
        )
        .expect("no run errored");
        (ended, runs, waits)
    }

    #[test]
    fn reads_network_failures_as_blips() {
        assert!(network_blip(APT_REFUSED));
        assert!(network_blip("curl: (6) Could not resolve host: github.com"));
        assert!(network_blip(
            "W: Failed to fetch http://deb.debian.org/debian/dists/trixie/InRelease  Temporary failure resolving 'deb.debian.org'"
        ));
        assert!(network_blip(
            "failed to fetch oauth token: Post \"https://auth.docker.io/token\": net/http: TLS handshake timeout"
        ));
    }

    #[test]
    fn reads_recipe_failures_and_a_missing_engine_as_final() {
        assert!(!network_blip(NO_SUCH_PACKAGE));
        assert!(!network_blip(
            "/tmp/bun.zip: FAILED\nsha256sum: WARNING: 1 computed checksum did NOT match"
        ));
        assert!(!network_blip(ENGINE_GONE));
    }

    #[test]
    fn a_build_that_passes_runs_once() {
        let (ended, runs, waits) = run(vec![Streamed {
            ok: true,
            said: String::new(),
        }]);
        assert!(ended.ok);
        assert_eq!(runs, 1);
        assert!(waits.is_empty());
    }

    #[test]
    fn a_refused_download_is_run_again_until_it_passes() {
        let (ended, runs, waits) = run(vec![
            failed(APT_REFUSED),
            Streamed {
                ok: true,
                said: String::new(),
            },
        ]);
        assert!(ended.ok);
        assert_eq!(runs, 2);
        assert_eq!(waits, vec![15]);
    }

    #[test]
    fn a_network_that_stays_down_stops_after_the_last_attempt() {
        let (ended, runs, waits) = run(vec![
            failed(APT_REFUSED),
            failed(APT_REFUSED),
            failed(APT_REFUSED),
        ]);
        assert!(!ended.ok);
        assert_eq!(runs, BUILD_ATTEMPTS as usize);
        assert_eq!(waits, vec![15, 45]);
    }

    #[test]
    fn a_recipe_failure_stops_at_once() {
        let (ended, runs, waits) = run(vec![failed(NO_SUCH_PACKAGE)]);
        assert!(!ended.ok);
        assert_eq!(runs, 1);
        assert!(waits.is_empty());
    }
}
