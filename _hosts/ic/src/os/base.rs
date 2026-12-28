use std::collections::HashMap;
use std::io::{Read, Write as _};
use std::os::unix::fs::FileExt as _;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use serde_json::{json, Value};

use super::Paths;
use crate::util::{bail, Fail, Result};

/* THE BASE, AS ic ASKS IT. Intentic OS (`_hosts/os`) is one program that answers typed requests on two sockets: `/run/os/status.sock` answers questions from anyone, `/run/os/owner.sock` does what root and the `intentic` user
ask. A request is one line of JSON and so is its answer; there is no sudo and no command line in between.

The base never goes to the network for a system: it checks and starts what it is handed. Fetching is here. A release is
five files under `release.json`'s `repository`, a URL: `<channel>.json` (what it is and the hash of every block), its two
signatures `<channel>.sig` and `<channel>.slh.sig`, and `<version>/root.img` and `<version>/kernel.efi`. Nothing here is
trusted by the base, which checks the signatures and every block again, so a download that went wrong costs time and
nothing else.

ONLY WHAT CHANGED IS DOWNLOADED. A system image carries a hash of each of its 4 KiB blocks (dm-verity's tree, at its
end), and so does the image that runs. So the new tree is fetched first, under a hundredth of the image, and every
block whose hash the running image has is copied from this disk. */

const BLOCK: u64 = 4096;
const HASH: usize = 32;
/// Blocks asked for in one request at most. A gap of a few known blocks is fetched rather than split over two.
const RUN: u64 = 4096;
const GAP: u64 = 16;
/// How many stretches are fetched at once.
const FETCHERS: usize = 8;

fn status_socket() -> PathBuf {
    Paths::here().at("/run/os/status.sock")
}

fn owner_socket() -> PathBuf {
    Paths::here().at("/run/os/owner.sock")
}

/// One request and its answer. `Refused` comes back as the error it is, in the base's own words.
fn ask(socket: &Path, request: &Value, limit: Duration) -> Result<Value> {
    let fail = |err: std::io::Error| Fail(format!("the system did not answer: {err}"));
    let mut stream = UnixStream::connect(socket).map_err(|err| match err.kind() {
        std::io::ErrorKind::PermissionDenied => {
            Fail("only root and the intentic user may change this machine".to_string())
        }
        _ => fail(err),
    })?;
    stream.set_read_timeout(Some(limit)).map_err(fail)?;
    stream
        .write_all(format!("{request}\n").as_bytes())
        .map_err(fail)?;
    let mut said = String::new();
    stream.read_to_string(&mut said).map_err(fail)?;
    let answer: Value = serde_json::from_str(said.trim())
        .map_err(|err| Fail(format!("the system answered what is not JSON: {err}")))?;
    match answer["Refused"]["why"].as_str() {
        Some(why) => Err(Fail(format!("{why}."))),
        None => Ok(answer),
    }
}

/// A question, answered on the socket everyone may ask on: `{"Status":{…}}` gives what is inside.
pub fn question(name: &str) -> Result<Value> {
    let mut answer = ask(&status_socket(), &json!(name), Duration::from_secs(30))?;
    Ok(answer[name].take())
}

/// Something to do, asked on the owner's socket.
pub fn tell(request: &Value, limit: Duration) -> Result<()> {
    ask(&owner_socket(), request, limit).map(|_| ())
}

/// Something to do or to ask that only the owner may, with what it answers.
pub fn told(request: &Value, limit: Duration) -> Result<Value> {
    ask(&owner_socket(), request, limit)
}

/// The time zone the owner picked, and whether the clock was set from the network (`ic os clock status`).
pub fn clock() -> Value {
    let paths = Paths::here();
    clock_value(
        &std::fs::read_to_string(paths.at("/var/lib/os/timezone")).unwrap_or_default(),
        super::read_json(&paths.at("/run/os/clock.json")).as_ref(),
    )
}

/// What a machine shows its time in until someone chooses.
pub const DEFAULT_ZONE: &str = "UTC";

/// The zone the base keeps and what it says of the clock, as `ic os clock status --json` says them. Pure.
fn clock_value(zone: &str, clock: Option<&Value>) -> Value {
    json!({
        "timezone": Some(zone.trim()).filter(|zone| !zone.is_empty()).unwrap_or(DEFAULT_ZONE),
        "synced": clock.is_some_and(|clock| clock["synced"] == true),
    })
}

/// Every zone name the image knows, out of the time zone database's one-file form. Pure.
pub fn zone_names(tzdata: &str) -> Vec<String> {
    let mut names: Vec<String> = tzdata
        .lines()
        .filter_map(|line| {
            let mut words = line.split_ascii_whitespace();
            match words.next()? {
                "Z" => words.next(),
                "L" => words.nth(1),
                _ => None,
            }
        })
        .map(str::to_string)
        .collect();
    names.push("UTC".to_string());
    names.sort();
    names.dedup();
    names
}

/// How this machine is online, out of the base's list of links (`ic os network status`). A cable counts first. Pure.
pub fn network_value(reply: &Value) -> Value {
    let up = |kind: &str| {
        reply["links"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|link| {
                link["kind"] == kind
                    && link["up"] == true
                    && link["address"].as_str().is_some_and(|a| !a.is_empty())
            })
    };
    if let Some(cable) = up("ethernet") {
        return json!({ "connected": true, "kind": "ethernet", "name": cable["name"], "signal": null });
    }
    if let Some(wifi) = up("wifi") {
        let name = wifi["network"].as_str().filter(|name| !name.is_empty());
        return json!({ "connected": true, "kind": "wifi", "name": name, "signal": name.map(|_| &wifi["signal"]) });
    }
    json!({ "connected": false, "kind": "none", "name": null, "signal": null })
}

/// The networks in reach as `ic os network wifi list --json` says them. Pure.
pub fn wifi_value(reply: &Value) -> Value {
    let networks: Vec<Value> = reply["networks"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|network| {
            json!({
                "ssid": network["ssid"],
                "signal": network["signal"],
                "secured": network["asks"] != "nothing",
                "known": network["known"],
                "active": network["active"],
            })
        })
        .collect();
    json!({ "adapter": reply["adapter"], "enabled": reply["enabled"], "networks": networks })
}

/// One system: what it is called, its version, and the digest that names it for good.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Image {
    /// Where its releases come from and the channel followed there (`https://intentic.dev/os/system:stable`).
    pub image: String,
    pub version: String,
    pub digest: String,
}

/// Where this machine stands between its systems.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Standing {
    pub booted: Image,
    /// The channel's newest release, as last asked for.
    pub newest: Option<Image>,
    /// Waits for the next start.
    pub staged: Option<Image>,
    /// What the machine can go back to.
    pub rollback: Option<Image>,
    /// The next start goes back to it.
    pub rollback_queued: bool,
    /// The owner has the disk's recovery key on paper; None for a disk that opens by itself.
    pub key_on_paper: Option<bool>,
}

/// Where the machine stands, as the base says it.
pub fn standing() -> Result<Standing> {
    let offer = super::read_json(&offer_path());
    Ok(between(&question("Status")?, &followed(), offer.as_ref()))
}

/// The channel this machine follows: the owner's choice, else the image's.
pub fn followed() -> String {
    let paths = Paths::here();
    let chosen = std::fs::read_to_string(channel_path()).unwrap_or_default();
    match chosen.trim() {
        "" => super::release(&paths)
            .ok()
            .and_then(|release| release["channel"].as_str().map(str::to_string))
            .filter(|channel| !channel.is_empty())
            .unwrap_or_else(|| "stable".to_string()),
        chosen => chosen.to_string(),
    }
}

fn channel_path() -> PathBuf {
    Paths::here().at("/var/lib/intentic-os/channel")
}

/// The newest release of the channel as last asked for, so a status says it without the network.
fn offer_path() -> PathBuf {
    Paths::here().at("/var/lib/intentic-os/offer.json")
}

/// What runs, what the next start tries, and what a rollback goes to, out of what the base says of its slots. Pure.
pub fn between(status: &Value, channel: &str, offer: Option<&Value>) -> Standing {
    let system = |release: &Value, hash: &Value| {
        let word = |value: &Value| value.as_str().unwrap_or_default().to_string();
        Image {
            image: format!("{}:{channel}", word(&release["repository"])),
            version: word(&release["version"]),
            digest: format!("sha256:{}", word(hash)),
        }
    };
    let waiting = status["waiting"].as_str().unwrap_or_default();
    let other = status["slots"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|slot| slot["running"] == false && slot["release"].is_object());
    let staged = other.is_some_and(|slot| !waiting.is_empty() && slot["hash"] == waiting);
    let held = other.map(|slot| system(&slot["release"], &slot["hash"]));
    Standing {
        booted: system(&status["release"], &status["booted"]),
        newest: offer.map(|offer| system(&offer["release"], &offer["rootHash"])),
        staged: held.clone().filter(|_| staged),
        rollback: held.filter(|_| !staged),
        rollback_queued: !staged && other.is_some_and(|slot| slot["next"] == true),
        key_on_paper: status["keyOnPaper"]
            .as_bool()
            .filter(|_| status["guard"] != "nothing"),
    }
}

/// The key a release's second signature is made with, and what that says it is for: it is over `release.json`, byte for
/// byte.
const SIGNED_BY_TOO: &str = "/usr/lib/os/release.slh.pub";
const RELEASE_DOMAIN: &str = "intentic-os-release";

/// `ic os signed <note> <signature>`: whether the key in this image's root signed the note. The base has the kernel check
/// the first signature, RSA's, and is linked with nothing that knows `hsig-root/1`; ic is, and lies in the same verified
/// root. So before it stages a release the base runs this on the bytes it read, and takes the release only when it ends
/// with 0.
pub fn signed(note: &Path, signature: &Path) -> Result<()> {
    let whole = |path: &Path| {
        std::fs::read(path).map_err(|err| Fail(format!("could not read {}: {err}", path.display())))
    };
    let key = whole(&Paths::here().at(SIGNED_BY_TOO))?;
    if !pq_suite::hsig_root::verify(RELEASE_DOMAIN, &whole(note)?, &whole(signature)?, &key) {
        bail!(
            "the release does not carry the {} signature of the key this system was made with.",
            pq_suite::hsig_root::SUITE
        );
    }
    Ok(())
}

/// Asks the channel for its newest release and remembers the answer.
pub fn look(channel: Option<&str>) -> Result<Value> {
    let channel = channel.map(str::to_string).unwrap_or_else(followed);
    let feed = Feed::here()?;
    let text = feed.small(&format!("{channel}.json"))?;
    let offer: Value = serde_json::from_slice(&text)
        .map_err(|err| Fail(format!("{} is not a release: {err}", feed.url)))?;
    super::write_atomic(&offer_path(), &text)?;
    Ok(offer)
}

/// Downloads the channel's newest release and hands it to the base for the next start. True when there was one to take.
pub fn stage(channel: Option<&str>) -> Result<bool> {
    let name = channel.map(str::to_string).unwrap_or_else(followed);
    let offer = look(Some(&name))?;
    let status = question("Status")?;
    if offer["rootHash"] == status["booted"] {
        return Ok(false);
    }
    let feed = Feed::here()?;
    let folder = Paths::here().at("/var/tmp/os-release");
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder)?;
    let done = (|| -> Result<()> {
        // The note as it was signed, byte for byte.
        std::fs::copy(offer_path(), folder.join("release.json"))?;
        std::fs::write(
            folder.join("release.sig"),
            feed.small(&format!("{name}.sig"))?,
        )?;
        std::fs::write(
            folder.join("release.slh.sig"),
            feed.small(&format!("{name}.slh.sig"))?,
        )?;
        let version = offer["release"]["version"].as_str().unwrap_or_default();
        if !super::update::valid_channel(version) {
            bail!("the release names a version that is not one: {version:?}");
        }
        feed.whole(&format!("{version}/kernel.efi"), &folder.join("kernel.efi"))?;
        let bytes = offer["rootBytes"].as_u64().unwrap_or_default();
        let kept = feed.image(
            &format!("{version}/root.img"),
            &folder.join("root.img"),
            bytes,
            &status,
        )?;
        crate::ui::note(&format!(
            "downloaded {} MB of {} MB; the rest was already here.",
            (bytes - kept) / 1_000_000,
            bytes / 1_000_000
        ));
        tell(
            &json!({ "Stage": { "folder": folder } }),
            Duration::from_secs(600),
        )
    })();
    let _ = std::fs::remove_dir_all(&folder);
    done.map(|()| true)
}

/// Follows another channel from now on, and stages what it has.
pub fn follow(channel: &str) -> Result<()> {
    look(Some(channel))?;
    super::write_atomic(&channel_path(), format!("{channel}\n").as_bytes())?;
    stage(None).map(|_| ())
}

/// How many blocks of data an image of this size holds: what is left is the tree of hashes over them. Pure.
pub fn data_blocks(whole: u64) -> u64 {
    let mut blocks = whole * 128 / 129;
    while blocks + tree_blocks(blocks) < whole {
        blocks += 1;
    }
    while blocks + tree_blocks(blocks) > whole {
        blocks -= 1;
    }
    blocks
}

/// The size of the hash tree over this many blocks: 128 hashes to a block, level on level. Pure.
pub fn tree_blocks(blocks: u64) -> u64 {
    let (mut total, mut level) = (0, blocks);
    while level > 1 {
        level = level.div_ceil(128);
        total += level;
    }
    total
}

/// Where the hashes of the data blocks start, in blocks: the tree is stored from its root down. Pure.
pub fn leaves_at(blocks: u64) -> u64 {
    blocks + tree_blocks(blocks) - blocks.div_ceil(128)
}

/// Which stretches of blocks to download, given for each block whether it is already here. Pure.
pub fn runs(have: &[bool]) -> Vec<(u64, u64)> {
    let mut out: Vec<(u64, u64)> = Vec::new();
    for at in (0..have.len() as u64).filter(|at| !have[*at as usize]) {
        match out.last_mut() {
            Some((from, to)) if at - *to <= GAP && at - *from < RUN => *to = at + 1,
            _ => out.push((at, at + 1)),
        }
    }
    out
}

/// Where releases are, and how they are asked for.
struct Feed {
    url: String,
    agent: ureq::Agent,
}

impl Feed {
    fn here() -> Result<Feed> {
        let release = super::release(&Paths::here())?;
        let url = release["repository"]
            .as_str()
            .unwrap_or_default()
            .trim_end_matches('/')
            .to_string();
        // Plain HTTP is for a machine under test beside its server: the base checks a signature either way.
        if !url.starts_with("https://") && !url.starts_with("http://") {
            bail!("this image names no address its updates come from ({url:?}).");
        }
        let agent = crate::platform::agent_within(&url, Duration::from_secs(30 * 60));
        Ok(Feed { url, agent })
    }

    fn get(&self, path: &str, range: Option<(u64, u64)>) -> Result<Box<dyn Read + Send>> {
        let url = format!("{}/{path}", self.url);
        let mut request = self.agent.get(&url);
        if let Some((from, to)) = range {
            request = request.header("Range", &format!("bytes={from}-{}", to - 1));
        }
        let response = request
            .call()
            .map_err(|err| Fail(format!("{url} could not be read: {err}")))?;
        if range.is_some() && response.status().as_u16() != 206 {
            bail!("{url} does not hand out part of a file.");
        }
        Ok(Box::new(response.into_body().into_reader()))
    }

    /// A file of a few kilobytes.
    fn small(&self, path: &str) -> Result<Vec<u8>> {
        let mut body = Vec::new();
        self.get(path, None)?.take(1 << 20).read_to_end(&mut body)?;
        Ok(body)
    }

    fn whole(&self, path: &str, to: &Path) -> Result<()> {
        let mut file = std::fs::File::create(to)?;
        std::io::copy(&mut self.get(path, None)?, &mut file)?;
        Ok(())
    }

    /// The system image at `to`, its known blocks out of the image that runs. Answers how many bytes did not have to come.
    fn image(&self, path: &str, to: &Path, bytes: u64, status: &Value) -> Result<u64> {
        let file = std::fs::File::create(to)?;
        file.set_len(bytes)?;
        let whole = bytes / BLOCK;
        let blocks = data_blocks(whole);
        let Some((source, known)) = running(status) else {
            self.whole(path, to)?;
            return Ok(0);
        };
        // The tree first: it says what each block has to be.
        let mut tree = vec![0; ((whole - blocks) * BLOCK) as usize];
        self.get(path, Some((blocks * BLOCK, bytes)))?
            .read_exact(&mut tree)?;
        file.write_all_at(&tree, blocks * BLOCK)?;
        let leaves = &tree[((leaves_at(blocks) - blocks) * BLOCK) as usize..];
        let mut have = vec![false; blocks as usize];
        let mut block = vec![0; BLOCK as usize];
        let mut kept = 0;
        for (at, here) in have.iter_mut().enumerate() {
            let hash = &leaves[at * HASH..at * HASH + HASH];
            let Some(from) = known.get(hash) else {
                continue;
            };
            if source.read_exact_at(&mut block, from * BLOCK).is_ok() {
                file.write_all_at(&block, at as u64 * BLOCK)?;
                *here = true;
                kept += BLOCK;
            }
        }
        let wanted = runs(&have);
        let next = AtomicUsize::new(0);
        // Several at once: over a long line, waiting for each to be answered takes longer than the bytes do.
        std::thread::scope(|scope| {
            let fetchers: Vec<_> = (0..FETCHERS.min(wanted.len()))
                .map(|_| {
                    scope.spawn(|| -> Result<()> {
                        while let Some((from, to)) =
                            wanted.get(next.fetch_add(1, Ordering::Relaxed))
                        {
                            let mut part = vec![0; ((to - from) * BLOCK) as usize];
                            self.get(path, Some((from * BLOCK, to * BLOCK)))?
                                .read_exact(&mut part)?;
                            file.write_all_at(&part, from * BLOCK)?;
                        }
                        Ok(())
                    })
                })
                .collect();
            fetchers.into_iter().try_for_each(|fetcher| {
                fetcher
                    .join()
                    .unwrap_or_else(|_| Err(Fail("a download ended without a word.".to_string())))
            })
        })?;
        Ok(kept)
    }
}

/// The image that runs, and where in it the block with each hash is.
fn running(status: &Value) -> Option<(std::fs::File, HashMap<[u8; HASH], u64>)> {
    let blocks = status["blocks"].as_u64().filter(|blocks| *blocks > 0)?;
    let image = std::fs::File::open(status["image"].as_str()?).ok()?;
    let mut leaves = vec![0; (blocks as usize) * HASH];
    image
        .read_exact_at(&mut leaves, leaves_at(blocks) * BLOCK)
        .ok()?;
    let known = leaves
        .chunks_exact(HASH)
        .enumerate()
        .map(|(at, hash)| (hash.try_into().expect("32 bytes"), at as u64))
        .collect();
    Some((image, known))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slot(name: &str, version: Option<&str>, hash: &str, running: bool, next: bool) -> Value {
        json!({
            "name": name, "hash": hash, "running": running, "next": next,
            "release": version.map(|version| json!({ "version": version, "repository": "https://intentic.dev/os/system" })),
        })
    }

    fn status(slots: Vec<Value>, waiting: &str) -> Value {
        json!({
            "release": { "version": "1.0", "repository": "https://intentic.dev/os/system" },
            "booted": "aa", "slots": slots, "waiting": waiting,
        })
    }

    fn image(version: &str, hash: &str) -> Image {
        Image {
            image: "https://intentic.dev/os/system:stable".to_string(),
            version: version.to_string(),
            digest: format!("sha256:{hash}"),
        }
    }

    #[test]
    fn an_update_in_place_is_staged_and_nothing_else_is() {
        let made = between(
            &status(
                vec![
                    slot("a", Some("1.0"), "aa", true, false),
                    slot("b", Some("1.1"), "bb", false, true),
                ],
                "bb",
            ),
            "stable",
            None,
        );
        assert_eq!(
            made,
            Standing {
                booted: image("1.0", "aa"),
                newest: None,
                staged: Some(image("1.1", "bb")),
                rollback: None,
                rollback_queued: false,
                key_on_paper: None,
            }
        );
    }

    #[test]
    fn the_other_system_is_the_rollback_and_says_when_it_is_next() {
        for next in [false, true] {
            let made = between(
                &status(
                    vec![
                        slot("a", Some("0.9"), "99", false, next),
                        slot("b", Some("1.0"), "aa", true, !next),
                    ],
                    "",
                ),
                "stable",
                None,
            );
            assert_eq!(made.staged, None);
            assert_eq!(made.rollback, Some(image("0.9", "99")));
            assert_eq!(made.rollback_queued, next);
        }
    }

    fn golden() -> Value {
        serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .expect("the golden file is JSON")
    }

    #[test]
    fn every_clock_and_network_answer_the_contract_shows_is_what_the_mapping_makes() {
        let golden = golden();
        assert_eq!(
            json!([
                clock_value("Europe/Warsaw\n", Some(&json!({ "synced": true }))),
                clock_value("", Some(&json!({ "synced": false }))),
            ]),
            golden["clockStatus"]
        );
        let cable = json!({ "name": "eth0", "kind": "ethernet", "up": true, "address": "10.0.0.5/24", "network": "", "signal": 0 });
        let wifi = json!({ "name": "wlan0", "kind": "wifi", "up": true, "address": "10.0.0.6/24", "network": "Home Fiber", "signal": 72 });
        let network = |links: Value| network_value(&json!({ "links": links, "online": true }));
        assert_eq!(
            json!([
                network(json!([wifi])),
                network(json!([cable])),
                network(json!([]))
            ]),
            golden["networkStatus"]
        );
        let heard = json!([
            { "ssid": "Home Fiber", "signal": 72, "asks": "password", "known": true, "active": true },
            { "ssid": "Café: Guest", "signal": 55, "asks": "nothing", "known": false, "active": false },
            { "ssid": "Office", "signal": 48, "asks": "account", "known": true, "active": false },
            { "ssid": "Neighbours 5G", "signal": 31, "asks": "password", "known": false, "active": false },
        ]);
        let reach = |adapter: bool, enabled: bool, heard: Value| {
            wifi_value(&json!({ "adapter": adapter, "enabled": enabled, "networks": heard }))
        };
        assert_eq!(
            json!([
                reach(true, true, heard),
                reach(true, false, json!([])),
                reach(false, false, json!([])),
            ]),
            golden["wifiList"]
        );
    }

    #[test]
    fn a_cable_comes_before_wifi_and_a_link_without_an_address_is_none() {
        let cable = json!({ "name": "eth0", "kind": "ethernet", "up": true, "address": "10.0.0.5/24", "network": "", "signal": 0 });
        let wifi = json!({ "name": "wlan0", "kind": "wifi", "up": true, "address": "10.0.0.6/24", "network": "Home Fiber", "signal": 72 });
        assert_eq!(
            network_value(&json!({ "links": [wifi, cable], "online": true })),
            json!({ "connected": true, "kind": "ethernet", "name": "eth0", "signal": null })
        );
        assert_eq!(
            network_value(&json!({ "links": [wifi], "online": true })),
            json!({ "connected": true, "kind": "wifi", "name": "Home Fiber", "signal": 72 })
        );
        let mut waiting = wifi.clone();
        waiting["address"] = json!("");
        assert_eq!(
            network_value(&json!({ "links": [waiting], "online": false }))["connected"],
            false
        );
    }

    #[test]
    fn networks_in_reach_say_whether_they_want_a_password() {
        let reply = json!({ "adapter": true, "enabled": true, "networks": [
            { "ssid": "Home Fiber", "signal": 72, "asks": "password", "known": true, "active": true },
            { "ssid": "Café", "signal": 55, "asks": "nothing", "known": false, "active": false },
        ]});
        let value = wifi_value(&reply);
        assert_eq!(value["networks"][0]["secured"], true);
        assert_eq!(value["networks"][1]["secured"], false);
        assert_eq!(value["enabled"], true);
    }

    #[test]
    fn zones_and_their_other_names_come_out_of_the_database() {
        let text = "# version 2026b\nR A 1916 o - Jun 14 23s 1 S\nZ Europe/Warsaw 1:24 - LMT 1880\n1:24 - WMT 1915 Au 5\nZ America/New_York -4:56:2 - LMT 1883\nL America/New_York US/Eastern\n";
        assert_eq!(
            zone_names(text),
            ["America/New_York", "Europe/Warsaw", "US/Eastern", "UTC"]
        );
    }

    #[test]
    fn an_empty_second_slot_is_no_rollback() {
        let made = between(
            &status(
                vec![
                    slot("a", Some("1.0"), "aa", true, true),
                    slot("b", None, "", false, false),
                ],
                "",
            ),
            "stable",
            Some(
                &json!({ "release": { "version": "1.1", "repository": "https://intentic.dev/os/system" }, "rootHash": "bb" }),
            ),
        );
        assert_eq!(made.rollback, None);
        assert_eq!(made.newest, Some(image("1.1", "bb")));
    }

    #[test]
    fn an_image_is_its_blocks_and_the_tree_over_them() {
        for blocks in [2, 128, 129, 28_900, 16_384, 16_385, 1_000_000] {
            assert_eq!(data_blocks(blocks + tree_blocks(blocks)), blocks);
        }
        assert_eq!(tree_blocks(129), 3);
        // Root, then the leaves.
        assert_eq!(leaves_at(129), 130);
    }

    #[test]
    fn near_blocks_come_together_and_far_ones_apart() {
        let mut have = vec![true; 10_000];
        for at in [3, 4, 9, 5000] {
            have[at] = false;
        }
        assert_eq!(runs(&have), vec![(3, 10), (5000, 5001)]);
        assert_eq!(runs(&vec![false; 5000]), vec![(0, 4096), (4096, 5000)]);
        assert!(runs(&[true, true]).is_empty());
    }
}
