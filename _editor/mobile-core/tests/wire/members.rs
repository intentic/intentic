//! What the reader themself may do, and the conversation with their assistant.

use crate::contract::{Samples, assert_daemon_route};
use intentic_mobile::wire::members::{self, HomeConversation, MemberSelf};

#[test]
fn own_access_and_the_assistants_conversation() {
    let mut samples = Samples::load("members.json");
    let only: Vec<bool> = samples
        .checked::<MemberSelf>("MemberSelfSchema")
        .iter()
        .map(|(_, person)| person.assistant_only())
        .collect();
    // The writer, the assistant's own guest, and the guest who chats, by the samples' names.
    assert_eq!(only, [false, false, true]);
    let homes = samples.checked::<HomeConversation>("HomeConversationSchema");
    let opened: Vec<bool> = homes.iter().map(|(_, home)| home.agent.is_some()).collect();
    assert_eq!(opened, [false, true]);
    samples.finish();
    for route in [members::SELF, members::HOME] {
        assert_daemon_route(route);
    }
}
