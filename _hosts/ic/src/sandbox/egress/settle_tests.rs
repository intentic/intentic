//! Every way the rules can fail to go in, on a scripted engine: each one must leave the sandbox closed, and none may
//! take a fence away.

use super::*;
use crate::world::{Reply, World};

const FENCED: &str = r#"{"profile":"internet-only","allow":[]}"#;
/// What only the helper's read, and only its write, is asked.
const READS: &str = "-c cat /etc/resolv.conf";
const WRITES: &str = "-c command -v nft";
const RUNNING: &str = "container inspect --format {{.State.Running}}";

fn holds(slug: &str, policy: &str) {
    let record = record::ChannelRecord {
        egress: Some(policy::parse(policy).unwrap()),
        side: Some(side::here().wire()),
        ..record::ChannelRecord::default()
    };
    record::write_file(&record::record_path(slug), &record).unwrap();
}

/// The sandbox `slug` on the engine, on the network ic made for it.
fn runs(world: &World, slug: &str) {
    world.docker.said(
        &format!("inspect --type container intentic-sandbox-{slug}"),
        format!(
            r#"[{{"Image":"sha256:abc","State":{{"Running":true}},"HostConfig":{{"NetworkMode":"intentic-workspace-{slug}"}},
            "NetworkSettings":{{"Networks":{{"intentic-workspace-{slug}":{{"IPAddress":"172.20.0.2"}}}}}}}}]"#
        ),
    );
    world.docker.said(
        &format!("network inspect intentic-workspace-{slug}"),
        format!(
            r#"[{{"Name":"intentic-workspace-{slug}","Id":"0123456789abcdef","Driver":"bridge",
            "Labels":{{"dev.intentic.kind":"network","dev.intentic.sandbox":"{slug}"}},"IPAM":{{"Config":[{{"Subnet":"172.20.0.0/16"}}]}}}}]"#
        ),
    );
}

/// The computer every test here starts from: `names` on the engine, and `work` among them with a policy that fences it.
fn machine(names: &[&str]) -> World {
    let world = World::new();
    world.docker.said("ps", names.join("\n"));
    world
        .docker
        .said("inspect --format {{.Image}}", "sha256:abc\n");
    holds("work", FENCED);
    runs(&world, "work");
    table(&world, "{}");
    world.docker.said(WRITES, "applied\n");
    world
}

/// The engine's host answers a read with this table.
fn table(world: &World, json: &str) {
    let said = format!("nameserver 192.168.1.1\n@@ic-egress@@\n{json}\n");
    world.docker.said(READS, said);
}

/// A table that holds the chains of these.
fn chains(slugs: &[&str]) -> String {
    let all: Vec<String> = slugs
        .iter()
        .map(|slug| {
            format!(
                r#"{{"chain":{{"name":"sbx_{}_forward"}}}}"#,
                render::id(slug)
            )
        })
        .collect();
    format!(r#"{{"nftables":[{}]}}"#, all.join(","))
}

fn settled(slug: &str) -> Value {
    settle(Some(&[slug.to_string()]))
        .remove(slug)
        .unwrap_or_default()
}

/// Every script nft was given.
fn scripts(world: &World) -> Vec<String> {
    let given = world.docker.all_given(WRITES).into_iter();
    given
        .map(|bytes| String::from_utf8(bytes).unwrap())
        .collect()
}

fn ran(world: &World, words: &str) -> bool {
    world
        .docker
        .ran()
        .iter()
        .any(|line| line.starts_with(words))
}

#[test]
fn a_fenced_sandboxs_rules_go_in_and_are_remembered_and_it_is_told() {
    let world = machine(&["intentic-sandbox-work"]);
    assert_eq!(settled("work")["state"], "enforced");
    let scripts = scripts(&world);
    assert_eq!(scripts.len(), 1);
    for rule in [
        "iifname != \"br-0123456789ab\" ip saddr != { 172.20.0.0/16 } return",
        "ip daddr { 192.168.1.1 } meta l4proto { tcp, udp } th dport 53 accept",
    ] {
        assert!(scripts[0].contains(rule), "{rule}");
    }
    let last = status::read_applied("work").unwrap();
    assert_eq!(last.state, "enforced");
    assert_eq!(last.matched.as_deref(), Some("network"));
    assert!(ran(
        &world,
        "exec -i intentic-sandbox-work sh -c mkdir -p /run/intentic"
    ));
    assert!(!ran(&world, "stop"));
    // A machine where nobody set a policy asks the engine nothing.
    world.docker.forget();
    assert!(settle(Some(&["plain".to_string()])).is_empty());
    assert!(world.docker.ran().is_empty());
}

#[test]
fn rules_cut_off_on_their_way_are_not_handed_to_nft() {
    let world = World::new();
    let nft = world.home().join("nft");
    std::fs::write(&nft, "#!/bin/sh\ncat > \"$0.took\"\n").unwrap();
    std::process::Command::new("chmod")
        .args(["755", &nft.to_string_lossy()])
        .status()
        .unwrap();
    let write = |rules: &str| {
        let mut command = std::process::Command::new("sh");
        let path = std::env::var("PATH").unwrap_or_default();
        command
            .args(["-c", WRITE_SCRIPT])
            .env("PATH", format!("{}:{path}", world.home().display()));
        intentic_bounded::capture_with_input(
            command,
            rules.as_bytes(),
            Duration::from_secs(20),
            intentic_bounded::Reach::Child,
        )
        .unwrap()
    };
    let script = whole(&render::transaction(&[Change::Remove("0123".into())]));
    let cut = write(&script[..script.len() / 2]);
    assert_eq!(cut.code, Some(1), "{cut:?}");
    assert!(cut.stderr.contains("they did not arrive whole"));
    assert!(!world.home().join("nft.took").exists());
    let ran = write(&script);
    assert_eq!(ran.stdout.trim(), TAKEN, "{ran:?}");
    let took = std::fs::read_to_string(world.home().join("nft.took")).unwrap();
    assert_eq!(took, script);
}

#[test]
fn only_nfts_own_word_says_the_rules_are_in() {
    let world = machine(&["intentic-sandbox-work"]);
    world.docker.said(RUNNING, "false\n");
    world.docker.said(WRITES, "");
    let shown = settled("work");
    assert_eq!(shown["state"], "failed");
    assert!(ran(&world, "stop intentic-sandbox-work"));
}

#[test]
fn rules_that_are_refused_stop_the_sandbox_and_hold_it_stopped_with_the_reason() {
    let world = machine(&["intentic-sandbox-work"]);
    world
        .docker
        .refused(WRITES, "Error: Could not process rule");
    world.docker.said(RUNNING, "false\n");
    let shown = settled("work");
    assert_eq!(shown["state"], "failed");
    assert_eq!(
        shown["reason"],
        "nft refused the rules: Error: Could not process rule. Its egress policy fences it, so it was stopped rather than left running unfenced; start it again once the cause is fixed (ic sandbox start work)."
    );
    assert!(ran(&world, "stop intentic-sandbox-work") && !ran(&world, "kill"));
    assert!(record::read("work").unwrap().held);
}

#[test]
fn a_sandbox_that_a_stop_does_not_stop_is_killed_and_one_that_still_runs_is_said_to() {
    let world = machine(&["intentic-sandbox-work"]);
    world.docker.refused(READS, "boom");
    world.docker.in_turn(
        RUNNING,
        &[Reply::Said("true\n".into()), Reply::Said("false\n".into())],
    );
    let said = settled("work")["reason"].to_string();
    assert!(said.contains("so it was stopped"), "{said}");
    assert!(ran(&world, "kill intentic-sandbox-work"));
    world.docker.refused(RUNNING, "error during connect: EOF");
    let said = settled("work")["reason"].to_string();
    assert!(
        said.contains(
            "it could not be stopped (error during connect: EOF): it may be running unfenced."
        ),
        "{said}"
    );
}

#[test]
fn an_engine_that_cannot_take_rules_leaves_it_running_and_says_so() {
    let world = machine(&["intentic-sandbox-work"]);
    world.docker.refused(READS, "Error: Protocol not supported");
    assert_eq!(settled("work")["state"], "unsupported");
    assert!(!ran(&world, "stop"));
    // One that does not say which images it has may have one.
    let world = machine(&["intentic-sandbox-work"]);
    world.docker.refused("ps", "error during connect: EOF");
    world.docker.said(
        "inspect --type container intentic-sandbox-work",
        r#"[{"State":{"Running":true},"HostConfig":{"NetworkMode":"bridge"}}]"#,
    );
    world.docker.said(RUNNING, "false\n");
    assert_eq!(settled("work")["state"], "failed");
}

#[test]
fn an_engine_that_does_not_answer_keeps_the_fence_it_has_and_closes_what_has_none() {
    let world = machine(&["intentic-sandbox-work"]);
    assert_eq!(settled("work")["state"], "enforced");
    world.docker.refused(
        "inspect --type container intentic-sandbox-work",
        "error during connect: EOF",
    );
    // Its chains are in the table: nothing is changed, taken out or stopped, and what ic did stays what it did.
    table(&world, &chains(&["work"]));
    assert_eq!(settled("work")["state"], "enforced");
    assert_eq!(scripts(&world).len(), 1);
    assert!(!ran(&world, "stop"));
    assert_eq!(status::read_applied("work").unwrap().state, "enforced");
    // They are not (the machine started again): it is closed.
    table(&world, "{}");
    world.docker.said(RUNNING, "false\n");
    let shown = settled("work");
    assert_eq!(shown["state"], "failed");
    let reason = shown["reason"].as_str().unwrap();
    assert!(
        reason.starts_with("docker did not say what it runs as: error during connect: EOF."),
        "{reason}"
    );
    assert!(ran(&world, "stop intentic-sandbox-work"));
}

#[test]
fn a_network_docker_does_not_describe_is_no_reason_to_fence_less() {
    let world = machine(&["intentic-sandbox-work"]);
    world.docker.said(RUNNING, "false\n");
    let network = "network inspect intentic-workspace-work";
    world.docker.refused(network, "error during connect: EOF");
    assert_eq!(settled("work")["state"], "failed");
    assert!(scripts(&world).is_empty());
    // One docker says it does not have is an answer: the container's own address is what is left to fence.
    world.docker.on(
        network,
        Reply::Runs(
            "echo '[]'; echo 'Error response from daemon: network intentic-workspace-work not found' >&2; exit 1"
                .into(),
        ),
    );
    assert_eq!(settled("work")["state"], "enforced");
    assert!(scripts(&world)[0].contains("\t\tip saddr != { 172.20.0.2 } return"));
}

#[test]
fn a_record_that_does_not_read_is_the_tightest_policy() {
    let world = machine(&["intentic-sandbox-work"]);
    // The record's place is one nothing can be read from.
    let record = record::record_path("work");
    std::fs::remove_file(&record).unwrap();
    std::fs::create_dir(&record).unwrap();
    assert_eq!(settled("work")["state"], "enforced");
    let script = &scripts(&world)[0];
    assert!(script.contains("# internet-only: every private range") && !script.contains("# allow"));
}

#[test]
fn a_baseline_that_does_not_read_is_the_tightest_one() {
    let world = World::new();
    let path = world.home().join("egress.json");
    assert_eq!(baseline(), (Baseline::default(), vec![]));
    std::fs::write(
        &path,
        r#"{"minimum":"internet-only","neverAllow":["Router.lan"]}"#,
    )
    .unwrap();
    assert_eq!(baseline().0.never_allow, ["router.lan"]);
    std::fs::write(&path, "{ no").unwrap();
    let (torn, said) = baseline();
    assert_eq!(torn.minimum, Profile::InternetOnly);
    assert!(said[0].contains("is not JSON"), "{said:?}");
    // One that is there and cannot be read is no machine without one.
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    let (closed, said) = baseline();
    assert_eq!(closed.minimum, Profile::InternetOnly);
    assert!(said[0].contains("could not be read ("), "{said:?}");
}

#[test]
fn one_sandboxs_refusal_fails_only_that_sandbox() {
    let world = machine(&["intentic-sandbox-work", "intentic-sandbox-lab"]);
    holds("lab", FENCED);
    runs(&world, "lab");
    world.docker.in_turn(
        WRITES,
        &[
            Reply::Refused("Error: no".into()),
            Reply::Said("applied\n".into()),
            Reply::Refused("Error: no".into()),
        ],
    );
    world.docker.said(RUNNING, "false\n");
    let all = settle(None);
    assert_eq!(all["work"]["state"], "enforced");
    assert_eq!(all["lab"]["state"], "failed");
    assert!(ran(&world, "stop intentic-sandbox-lab"));
    assert!(!ran(&world, "stop intentic-sandbox-work"));
    assert_eq!(scripts(&world).len(), 3);
}

#[test]
fn rules_that_could_not_be_taken_out_are_remembered_until_they_are() {
    let world = machine(&["intentic-sandbox-work"]);
    holds("work", r#"{"profile":"open","allow":[]}"#);
    let last = Applied {
        state: "enforced".into(),
        ..Applied::default()
    };
    status::write_applied("work", &last);
    table(&world, &chains(&["work"]));
    world.docker.refused(WRITES, "Error: busy");
    assert_eq!(settled("work")["state"], "off");
    // An open sandbox is not stopped for it.
    assert!(!ran(&world, "stop"));
    assert_eq!(status::remembered(), ["work"]);
    // Nor is it forgotten because the engine did not answer.
    world.docker.refused(READS, "error during connect: EOF");
    assert_eq!(settled("work")["state"], "off");
    assert_eq!(status::remembered(), ["work"]);
    table(&world, &chains(&["work"]));
    world.docker.said(WRITES, "applied\n");
    assert_eq!(settled("work")["state"], "off");
    assert!(status::remembered().is_empty());
}

#[test]
fn only_what_is_neither_on_the_engine_nor_remembered_is_swept_and_the_table_stays() {
    let world = machine(&["intentic-sandbox-work", "intentic-sandbox-other"]);
    // Compose is between its remove and its create of this one: it is on no list, and its fence must stand.
    let last = Applied {
        state: "enforced".into(),
        ..Applied::default()
    };
    status::write_applied("between", &last);
    table(&world, &chains(&["work", "between", "other", "stale"]));
    assert_eq!(settled("work")["state"], "enforced");
    let script = scripts(&world)[0].clone();
    let stale = format!(
        "delete set inet intentic_egress sbx_{}_b4p",
        render::id("stale")
    );
    assert!(script.contains(&stale));
    for kept in ["between", "other"] {
        assert!(!script.contains(&render::id(kept)), "{kept}");
    }
    // Docker is asked which are there once the table was read: one fenced in between is on both.
    let lines = world.docker.ran();
    let read = lines.iter().position(|line| line.contains(READS));
    let listed = lines.iter().rposition(|line| line.starts_with("ps"));
    assert!(listed > read, "{lines:?}");
    // The last one out leaves the table, which another ic may be filling.
    table(&world, &chains(&["work"]));
    forget("work");
    assert_eq!(scripts(&world).len(), 2);
    for script in scripts(&world) {
        assert!(!script.contains("delete table"), "{script}");
    }
}

#[test]
fn a_removed_sandboxs_rules_go_and_one_the_engine_did_not_answer_about_is_remembered() {
    let world = machine(&["intentic-sandbox-work"]);
    forget("never");
    assert!(world.docker.ran().is_empty());
    let last = Applied {
        state: "enforced".into(),
        ..Applied::default()
    };
    status::write_applied("gone", &last);
    world.docker.refused(READS, "error during connect: EOF");
    forget("gone");
    assert_eq!(status::remembered(), ["gone"]);
    table(&world, &chains(&["gone"]));
    world.docker.refused(WRITES, "Error: busy");
    forget("gone");
    assert_eq!(status::remembered(), ["gone"]);
    world.docker.said(WRITES, "applied\n");
    forget("gone");
    assert!(status::remembered().is_empty());
}

#[test]
fn a_name_another_process_holds_is_no_refusal_of_the_rules() {
    let world = machine(&["intentic-sandbox-work"]);
    world.docker.in_turn(
        WRITES,
        &[
            Reply::Refused("Conflict. The container name \"/x\" is already in use".into()),
            Reply::Said("applied\n".into()),
        ],
    );
    assert_eq!(settled("work")["state"], "enforced");
    let names = world.docker.ran_with(&format!(
        "run --rm -i --name intentic-egress-{}-0-1",
        std::process::id()
    ));
    assert_eq!(names.len(), 1);
}

#[test]
fn a_policy_is_saved_once_its_rules_are_in_and_one_that_is_refused_is_not() {
    let world = machine(&["intentic-sandbox-work"]);
    world.docker.said("version", "linux");
    let to = |address: &str| {
        format!(r#"{{"profile":"internet-only","allow":[{{"to":"{address}","ports":[445]}}]}}"#)
    };
    set("work", &to("192.168.1.20"), true).unwrap();
    let held = || policy::canonical_json(&record::read("work").unwrap().egress.unwrap());
    assert!(held().contains("192.168.1.20"));
    world.docker.refused(WRITES, "Error: no");
    let refused = set("work", &to("192.168.1.30"), true).unwrap_err().0;
    assert!(
        refused.contains("its rules could not be put in: nft refused the rules: Error: no"),
        "{refused}"
    );
    assert!(held().contains("192.168.1.20"));
}

#[test]
fn a_policy_is_not_touched_while_docker_does_not_say_what_the_sandbox_is() {
    let world = machine(&["intentic-sandbox-work"]);
    world.docker.said("version", "linux");
    world.docker.refused(
        "inspect --type container intentic-sandbox-work",
        "error during connect: EOF",
    );
    let refused = set("work", r#"{"profile":"open","allow":[]}"#, false).unwrap_err();
    assert!(
        refused.0.contains("docker did not say what it runs as"),
        "{}",
        refused.0
    );
    let held = record::read("work").unwrap().egress.unwrap();
    assert_eq!(held.profile, Profile::InternetOnly);
}

#[test]
fn every_sandbox_start_docker_tells_of_is_fenced_through_the_kept_helper_until_the_stream_ends() {
    let world = machine(&["intentic-sandbox-work"]);
    world.docker.said("version", "linux");
    let name = kept_name(&side::here().wire());
    world.docker.refused(
        "inspect --format {{.State.Running}} {{.Image}}",
        "no such object",
    );
    world.docker.said(&format!("run -d --name {name}"), "id\n");
    let exec = format!("exec -i {name} sh");
    world.docker.said(
        &format!("{exec} {READS}"),
        "nameserver 192.168.1.7\n@@ic-egress@@\n{}\n",
    );
    world.docker.in_turn(
        &format!("{exec} {WRITES}"),
        &[
            Reply::Refused(format!(
                "Error response from daemon: No such container: {name}"
            )),
            Reply::Said("applied\n".into()),
        ],
    );
    world.docker.said(
        "events",
        "{\"Type\":\"container\",\"Action\":\"start\",\"Actor\":{\"Attributes\":{\"name\":\"intentic-sandbox-work\"}}}\n",
    );
    let ended = follow().unwrap_err().0;
    assert!(
        ended.starts_with("docker's event stream ended (the engine stopped?)"),
        "{ended}"
    );
    // The helper that was gone was started again, and the rules went through it with its own resolvers.
    let through = world.docker.all_given(&format!("{exec} {WRITES}"));
    assert_eq!(through.len(), 2);
    assert_eq!(through[0], through[1]);
    let script = String::from_utf8(through[1].clone()).unwrap();
    assert!(
        script.contains("ip daddr { 192.168.1.7 } meta l4proto { tcp, udp } th dport 53 accept")
    );
    assert_eq!(world.docker.ran().last().unwrap(), &format!("rm -f {name}"));
}

#[test]
fn a_follower_whose_helper_cannot_be_had_puts_its_rules_in_with_a_helper_of_their_own() {
    let world = machine(&["intentic-sandbox-work"]);
    world.docker.refused(
        "exec -i kept sh -c",
        "Error response from daemon: container kept is not running",
    );
    world.docker.refused("run -d --name kept", "no space left");
    let mut kept = Follower {
        name: "kept".into(),
        image: "sha256:abc".into(),
        resolvers: vec![],
    };
    assert_eq!(kept.nft("rules\n"), Helper::Ran("applied\n".into()));
    assert_eq!(scripts(&world).last().unwrap(), "rules\n# whole\n");
    // Refused rules are refused, not asked of another helper.
    world
        .docker
        .refused("exec -i kept sh -c", "Error: syntax error");
    assert_eq!(
        kept.nft("rules\n"),
        Helper::Failed("nft refused the rules: Error: syntax error".into())
    );
}
