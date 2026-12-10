use std::io::{Read, Write};

use aws_lc_rs::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use aws_lc_rs::hkdf;
use pq_suite::hkem;

use crate::util::{bail, Fail, Result};

/* THE MOVE'S OWN CHANNEL (2026-11-11, post-quantum since 2026-12-01). One sandbox crosses from one of the owner's
computers to another over a single TCP stream: dialled directly on the LAN, or pumped by the calling sandbox's daemon
between two `devices reach` tunnels when no direct route exists. Either way the bytes pass through things that must not
read them (the relay daemon, the LAN), and the stream carries the sandbox's env, credentials, at-rest key and backup key:
a recording kept until a quantum computer can break X25519 would open all of them, so the agreement is hkem/1
(X25519 + ML-KEM-1024, docs/architecture/cryptography.md) from `_shared/pq-suite`, on the aws-lc-rs rustls already builds.

ICMOVE2, step by step (T is the target's hkem/1 public key, S the source's, each 1600 bytes and made for this move alone):
- The target makes T and prints it (`ready`); the daemon starts the source with it (`move-out --peer T`). The source
  makes S and prints it (`key`); the daemon hands it to the waiting target (`move-in --peer S`). The daemon carries both
  and never parses them; no agent sees either.
- context = "intentic-move/v2\0" ‖ T ‖ S ‖ move id: what both agreements are bound to (hkem/1's `context`).
- The source sends its hello: "ICMOVE2\n" ‖ 'S' ‖ S ‖ enc_T ‖ id length ‖ id, where (enc_T, k_T) is its hkem/1
  encapsulation to T under the context and info "intentic-move/v2 to-target".
- The target refuses a hello whose key is not the S the daemon handed it (constant time), sending nothing. Otherwise it
  opens enc_T (k_T), encapsulates back to S, (enc_S, k_S) under info "intentic-move/v2 to-source", and answers
  "ICMOVE2\n" ‖ 'T' ‖ T ‖ enc_S ‖ id length ‖ id. The source refuses an answer naming any key but T, then opens enc_S.
- Each direction's AES-256-GCM key is HKDF-SHA256(salt = context, ikm = k_T ‖ k_S), info "intentic-move/v2
  source-to-target" or "intentic-move/v2 target-to-source". Both secrets go into both keys, so only the holder of T's
  private half and the holder of S's can read or write either direction: an impostor in either role (even one that
  replays the right public key) derives nothing, and its first record fails to open. The target's first record is the
  ready Ack the source waits for before it stops the sandbox; the source's first is the manifest.
- Records are framed (u32 length, ≤ 1 MiB of plaintext each) and sealed with a 96-bit nonce that is the record's counter:
  a dropped, repeated or reordered record fails to open. The stream ends with an authenticated END record naming how many
  records came before it; a stream that stops without one is a failure, never a short sandbox.

ICMOVE1 (two ephemeral X25519 keys, 2026-11-11) is gone: the daemon moves a sandbox only between computers whose ic both
say `sandbox-move-pq` (features.rs), so no ic of this version ever meets one that speaks it.

Rejected: TLS with self-signed certificates (pinning the certificate is the same key exchange with more parts); a ticket
the daemon mints (it would hold a secret that opens the stream); one hkem/1 agreement with the source authenticated by
its X25519 key alone (its half of the proof would fall with X25519, and two encapsulations cost one more round trip
and 1.6 kB). */

/// What a sealed record holds at most, before its kind byte and tag.
pub const MAX_RECORD: usize = 1 << 20;
const TAG_LEN: usize = 16;
const MAGIC: &[u8; 8] = b"ICMOVE2\n";
/// What an ic from before 2026-12-01 greets with, named only to say so.
const OLD_MAGIC: &[u8; 8] = b"ICMOVE1\n";
/// The longest move id a hello carries.
const MAX_ID: usize = 64;
/// A side's key for one move, as it travels: an hkem/1 public key, X25519's 32 bytes then ML-KEM-1024's 1568.
pub const KEY_BYTES: usize = hkem::PUBLIC_BYTES;
/// A side's key for one move.
pub type MoveKey = [u8; KEY_BYTES];
const CONTEXT_LABEL: &[u8] = b"intentic-move/v2\0";
const INFO_TO_TARGET: &str = "intentic-move/v2 to-target";
const INFO_TO_SOURCE: &str = "intentic-move/v2 to-source";
const SOURCE_TO_TARGET: &[u8] = b"intentic-move/v2 source-to-target";
const TARGET_TO_SOURCE: &[u8] = b"intentic-move/v2 target-to-source";
const NOT_THE_ONE: &str = "the computer that answered is not the one this move was set up with: its key differs from the one handed over. Nothing was sent.";

/// Which end of the move a side is: the source sends the sandbox, the target receives it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Source,
    Target,
}

impl Role {
    fn byte(self) -> u8 {
        match self {
            Role::Source => b'S',
            Role::Target => b'T',
        }
    }

    fn other(self) -> Role {
        match self {
            Role::Source => Role::Target,
            Role::Target => Role::Source,
        }
    }
}

/// What a sealed record is. The kind rides inside the sealed plaintext, so it is authenticated with the payload.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// The source's manifest: everything the target needs to make the sandbox again (JSON).
    Manifest,
    /// A section of bytes begins (JSON: what it is).
    Begin,
    /// Bytes of the section in progress.
    Data,
    /// The section ends (JSON: its file list's count and hash, for the target to compare).
    Finish,
    /// A key file's bytes (JSON: which, and the bytes).
    Key,
    /// The target's answer: up, or failed and why (JSON).
    Verdict,
    /// The source has taken the verdict.
    Ack,
    /// (2026-12-09) A warm move's word between sections (JSON): the source waits for its sandbox to be idle, or gives
    /// up and says why. Sent only to a target that offered the warm move, so no older ic ever reads one.
    Note,
    /// The authenticated end of a direction's stream (8 bytes: how many records came before it).
    End,
}

impl Kind {
    fn byte(self) -> u8 {
        match self {
            Kind::Manifest => 1,
            Kind::Begin => 2,
            Kind::Data => 3,
            Kind::Finish => 4,
            Kind::Key => 5,
            Kind::Verdict => 6,
            Kind::Ack => 7,
            Kind::Note => 8,
            Kind::End => 0x7f,
        }
    }

    fn of(byte: u8) -> Option<Kind> {
        Some(match byte {
            1 => Kind::Manifest,
            2 => Kind::Begin,
            3 => Kind::Data,
            4 => Kind::Finish,
            5 => Kind::Key,
            6 => Kind::Verdict,
            7 => Kind::Ack,
            8 => Kind::Note,
            0x7f => Kind::End,
            _ => return None,
        })
    }
}

/// A side's hkem/1 key pair for one move: its public half travels, the private halves never leave this process.
pub struct Keys {
    pub public: MoveKey,
    pair: hkem::KeyPair,
}

impl Keys {
    pub fn generate() -> Result<Keys> {
        let pair = hkem::KeyPair::generate()
            .map_err(|_| Fail("could not make a key for the move.".to_string()))?;
        let public = pair
            .public()
            .to_bytes()
            .try_into()
            .map_err(|_| Fail("could not make a key for the move.".to_string()))?;
        Ok(Keys { public, pair })
    }
}

/// A public key as it travels in a flow line and a flag: base64url without padding (2134 characters). Pure.
pub fn encode_key(key: &MoveKey) -> String {
    crate::util::base64(key)
        .trim_end_matches('=')
        .replace('+', "-")
        .replace('/', "_")
}

/// The other way round; None for anything that is not a whole move key of it. Pure.
pub fn decode_key(text: &str) -> Option<MoveKey> {
    decode(text)?.try_into().ok()
}

/// Whether a flag holds the 32-byte X25519 key an ic from before 2026-12-01 hands over, so the refusal can say to
/// update the other computer rather than that the key is no key. Pure.
pub fn is_classical_key(text: &str) -> bool {
    decode(text).is_some_and(|bytes| bytes.len() == 32)
}

fn decode(text: &str) -> Option<Vec<u8>> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let text = text.trim().trim_end_matches('=');
    let mut out = Vec::with_capacity(KEY_BYTES);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in text.bytes() {
        let c = match c {
            b'+' => b'-',
            b'/' => b'_',
            c => c,
        };
        let value = ALPHABET.iter().position(|&a| a == c)? as u32;
        acc = (acc << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// What to say when the other computer's key is the classical one: its ic predates ICMOVE2.
pub const CLASSICAL_PEER: &str = "the other computer's ic is too old for this move: it only knows the classical channel. Update ic there (it updates with that computer's agent), then move again.";

/// A hello as it arrived: the key it names and the encapsulation it carries to the reader's key.
pub struct Hello {
    pub public: MoveKey,
    pub enc: hkem::Encapsulation,
}

/// The plaintext hello each side sends: who it is, its key, its encapsulation to the other's key, and which move. Pure.
pub fn hello(role: Role, move_id: &str, public: &MoveKey, enc: &hkem::Encapsulation) -> Vec<u8> {
    let id = &move_id.as_bytes()[..move_id.len().min(MAX_ID)];
    let mut out = Vec::with_capacity(MAGIC.len() + 2 + KEY_BYTES + hkem::ENC_BYTES + id.len());
    out.extend_from_slice(MAGIC);
    out.push(role.byte());
    out.extend_from_slice(public);
    out.extend_from_slice(&enc.to_bytes());
    out.push(id.len() as u8);
    out.extend_from_slice(id);
    out
}

/// Read the other side's hello: refused unless it is the other role, of this move. Its key is not yet checked.
pub fn read_hello(from: &mut impl Read, me: Role, move_id: &str) -> Result<Hello> {
    // The magic and the role first, so a stranger's probe is told apart before 3 kB are waited for.
    let mut head = [0u8; 9];
    from.read_exact(&mut head)
        .map_err(|err| Fail(format!("the other computer sent no greeting ({err}).")))?;
    if &head[..8] == OLD_MAGIC {
        bail!("{CLASSICAL_PEER}");
    }
    if &head[..8] != MAGIC {
        bail!("whatever answered is not an ic taking part in a move.");
    }
    if head[8] != me.other().byte() {
        bail!("the other end is not the other side of this move.");
    }
    let mut body = vec![0u8; KEY_BYTES + hkem::ENC_BYTES + 1];
    from.read_exact(&mut body).map_err(|err| {
        Fail(format!(
            "the other computer's greeting was cut short ({err})."
        ))
    })?;
    let mut id = vec![0u8; body[KEY_BYTES + hkem::ENC_BYTES] as usize];
    from.read_exact(&mut id).map_err(|err| {
        Fail(format!(
            "the other computer's greeting was cut short ({err})."
        ))
    })?;
    if id != move_id.as_bytes() {
        bail!("the other end is taking part in a different move.");
    }
    let (public, rest) = body.split_at(KEY_BYTES);
    let enc = hkem::Encapsulation::from_bytes(&rest[..hkem::ENC_BYTES])
        .map_err(|_| Fail("the other computer's greeting is malformed.".to_string()))?;
    Ok(Hello {
        public: public.try_into().expect("split at the key's length"),
        enc,
    })
}

/// What both agreements are bound to: the move and both sides' keys, the target's first. Every field before the id is
/// of fixed length, so the bytes read one way only. Pure.
fn context(move_id: &str, target: &MoveKey, source: &MoveKey) -> Vec<u8> {
    [CONTEXT_LABEL, target, source, move_id.as_bytes()].concat()
}

fn unusable() -> Fail {
    Fail("the other computer's key or greeting does not make a usable agreement.".to_string())
}

/// One direction's sealing key and its record counter.
pub struct Sealer {
    key: LessSafeKey,
    counter: u64,
}

/// One direction's opening key and the counter it expects next.
pub struct Opener {
    key: LessSafeKey,
    counter: u64,
    ended: bool,
}

/// Both directions of an agreed move, as this side sees them.
pub struct Session {
    pub send: Sealer,
    pub receive: Opener,
}

/// A record's nonce: four zero bytes, then its counter (u64, big-endian). Pure.
fn nonce_bytes(counter: u64) -> [u8; 12] {
    let mut bytes = [0u8; 12];
    bytes[4..].copy_from_slice(&counter.to_be_bytes());
    bytes
}

fn nonce(counter: u64) -> Nonce {
    Nonce::assume_unique_for_key(nonce_bytes(counter))
}

/// The session from both agreements' keys (the one made to the target first): one AES-256-GCM key per direction, each
/// from both. Pure.
fn session(
    role: Role,
    to_target: &[u8; hkem::KEY_BYTES],
    to_source: &[u8; hkem::KEY_BYTES],
    context: &[u8],
) -> Result<Session> {
    let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, context)
        .extract(&[to_target.as_slice(), to_source.as_slice()].concat());
    let key = |label: &[u8]| -> Result<LessSafeKey> {
        let info = [label];
        let okm = prk
            .expand(&info, &AES_256_GCM)
            .map_err(|_| Fail("could not derive the move's keys.".to_string()))?;
        Ok(LessSafeKey::new(UnboundKey::from(okm)))
    };
    let (to_target_key, to_source_key) = (key(SOURCE_TO_TARGET)?, key(TARGET_TO_SOURCE)?);
    let (send, receive) = match role {
        Role::Source => (to_target_key, to_source_key),
        Role::Target => (to_source_key, to_target_key),
    };
    Ok(Session {
        send: Sealer {
            key: send,
            counter: 0,
        },
        receive: Opener {
            key: receive,
            counter: 0,
            ended: false,
        },
    })
}

/// The source's half before the target has answered: the hello to send, and what finishing needs.
pub struct Opening {
    pub hello: Vec<u8>,
    keys: Keys,
    target: MoveKey,
    context: Vec<u8>,
    to_target: [u8; hkem::KEY_BYTES],
}

/// Open as the source: an encapsulation to the target's key, the one the daemon handed over. Consumes the source's
/// keys: one move each.
pub fn open(keys: Keys, target: &MoveKey, move_id: &str) -> Result<Opening> {
    let context = context(move_id, target, &keys.public);
    let to = hkem::PublicKey::from_bytes(target).map_err(|_| unusable())?;
    let (enc, to_target) =
        hkem::encapsulate(&to, &context, INFO_TO_TARGET).map_err(|_| unusable())?;
    Ok(Opening {
        hello: hello(Role::Source, move_id, &keys.public, &enc),
        keys,
        target: *target,
        context,
        to_target,
    })
}

impl Opening {
    /// Finish with the target's hello: refused unless it names the target's key, then both agreements make the session.
    pub fn finish(self, answer: &Hello) -> Result<Session> {
        if !is_expected(&answer.public, &self.target) {
            bail!("{NOT_THE_ONE}");
        }
        let to_source = self
            .keys
            .pair
            .decapsulate(&answer.enc, &self.context, INFO_TO_SOURCE)
            .map_err(|_| unusable())?;
        session(Role::Source, &self.to_target, &to_source, &self.context)
    }
}

/// Answer the source's hello as the target: refused unless it names `source`, the key the daemon handed over. Its
/// encapsulation is then opened and one made back to the source's key. Answers the hello to send back, and the session.
/// Borrows the target's keys: a stranger's refused hello leaves them for the real source.
pub fn answer(
    keys: &Keys,
    opening: &Hello,
    source: &MoveKey,
    move_id: &str,
) -> Result<(Vec<u8>, Session)> {
    if !is_expected(&opening.public, source) {
        bail!("{NOT_THE_ONE}");
    }
    let context = context(move_id, &keys.public, source);
    let to_target = keys
        .pair
        .decapsulate(&opening.enc, &context, INFO_TO_TARGET)
        .map_err(|_| unusable())?;
    let back = hkem::PublicKey::from_bytes(source).map_err(|_| unusable())?;
    let (enc, to_source) =
        hkem::encapsulate(&back, &context, INFO_TO_SOURCE).map_err(|_| unusable())?;
    let session = session(Role::Target, &to_target, &to_source, &context)?;
    Ok((hello(Role::Target, move_id, &keys.public, &enc), session))
}

impl Sealer {
    /// One record, framed and sealed, ready to write.
    pub fn seal(&mut self, kind: Kind, payload: &[u8]) -> Result<Vec<u8>> {
        if payload.len() > MAX_RECORD {
            bail!("a record of {} bytes is over the limit.", payload.len());
        }
        let mut sealed = Vec::with_capacity(1 + payload.len() + TAG_LEN);
        sealed.push(kind.byte());
        sealed.extend_from_slice(payload);
        self.key
            .seal_in_place_append_tag(nonce(self.counter), Aad::empty(), &mut sealed)
            .map_err(|_| Fail("could not seal a record.".to_string()))?;
        self.counter += 1;
        let mut record = Vec::with_capacity(4 + sealed.len());
        record.extend_from_slice(&(sealed.len() as u32).to_be_bytes());
        record.extend_from_slice(&sealed);
        Ok(record)
    }

    /// Seal and write one record.
    pub fn send(&mut self, to: &mut impl Write, kind: Kind, payload: &[u8]) -> Result<()> {
        let record = self.seal(kind, payload)?;
        to.write_all(&record).map_err(|err| {
            Fail(format!(
                "the connection to the other computer broke ({err})."
            ))
        })
    }

    /// The authenticated end of this direction.
    pub fn end(&mut self, to: &mut impl Write) -> Result<()> {
        let count = self.counter;
        self.send(to, Kind::End, &count.to_be_bytes())?;
        to.flush().map_err(|err| {
            Fail(format!(
                "the connection to the other computer broke ({err})."
            ))
        })
    }
}

impl Opener {
    /// Read and open the next record. A record that does not open (tampered, reordered, replayed, under another key)
    /// is an error, and so is the stream stopping before its END.
    pub fn next(&mut self, from: &mut impl Read) -> Result<(Kind, Vec<u8>)> {
        if self.ended {
            bail!("the other computer sent more after it said it was done.");
        }
        let mut length = [0u8; 4];
        from.read_exact(&mut length).map_err(|err| {
            Fail(format!(
                "the stream from the other computer stopped before its end ({err})."
            ))
        })?;
        let length = u32::from_be_bytes(length) as usize;
        if !(1 + TAG_LEN..=1 + MAX_RECORD + TAG_LEN).contains(&length) {
            bail!("the other computer sent a record of an impossible size ({length} bytes).");
        }
        let mut sealed = vec![0u8; length];
        from.read_exact(&mut sealed).map_err(|err| {
            Fail(format!(
                "the stream from the other computer stopped inside a record ({err})."
            ))
        })?;
        let opened = self
            .key
            .open_in_place(nonce(self.counter), Aad::empty(), &mut sealed)
            .map_err(|_| {
                Fail("a record from the other computer did not authenticate: the stream was changed, reordered or cut, or it is not the computer this move was set up with.".to_string())
            })?;
        let expected = self.counter;
        self.counter += 1;
        let kind = Kind::of(opened[0]).ok_or_else(|| {
            Fail(format!(
                "the other computer sent a record of unknown kind {}.",
                opened[0]
            ))
        })?;
        let payload = opened[1..].to_vec();
        if kind == Kind::End {
            let said = payload
                .get(..8)
                .and_then(|bytes| bytes.try_into().ok())
                .map(u64::from_be_bytes);
            if said != Some(expected) {
                bail!("the other computer's stream ended with a count that does not match what arrived.");
            }
            self.ended = true;
        }
        Ok((kind, payload))
    }
}

fn send_hello(stream: &mut impl Write, hello: &[u8]) -> Result<()> {
    stream
        .write_all(hello)
        .and_then(|()| stream.flush())
        .map_err(|err| Fail(format!("could not greet the other computer ({err}).")))
}

/// Whether the key a greeting named is the one the daemon handed over, compared in constant time. Pure.
pub fn is_expected(theirs: &MoveKey, wanted: &MoveKey) -> bool {
    theirs
        .iter()
        .zip(wanted)
        .fold(0u8, |differ, (a, b)| differ | (a ^ b))
        == 0
}

/// The source's handshake over `stream`: its hello out, the target's in, checked against `target` (the key the daemon
/// handed over). Nothing sealed has gone either way when it fails.
pub fn source_handshake<S: Read + Write>(
    stream: &mut S,
    keys: Keys,
    move_id: &str,
    target: &MoveKey,
) -> Result<Session> {
    let opening = open(keys, target, move_id)?;
    send_hello(stream, &opening.hello)?;
    let answer = read_hello(stream, Role::Source, move_id)?;
    opening.finish(&answer)
}

/// The target's handshake over `stream`: the source's hello in, then `expected` (the source's key the daemon handed
/// over, asked only once a hello is in), then this side's hello out. A stranger is sent nothing at all.
pub fn target_handshake<S: Read + Write>(
    stream: &mut S,
    keys: &Keys,
    move_id: &str,
    expected: impl FnOnce() -> Result<MoveKey>,
) -> Result<Session> {
    let opening = read_hello(stream, Role::Target, move_id)?;
    let (hello, session) = answer(keys, &opening, &expected()?, move_id)?;
    send_hello(stream, &hello)?;
    Ok(session)
}

/// Both ends of one honest move, agreed in memory: for the tests that need a session and not the handshake.
#[cfg(test)]
pub fn pair(move_id: &str) -> (Session, Session) {
    let source = Keys::generate().unwrap();
    let target = Keys::generate().unwrap();
    let (source_public, target_public) = (source.public, target.public);
    let opening = open(source, &target_public, move_id).unwrap();
    let theirs = read_hello(
        &mut std::io::Cursor::new(&opening.hello),
        Role::Target,
        move_id,
    )
    .unwrap();
    let (back, receiving) = answer(&target, &theirs, &source_public, move_id).unwrap();
    let back = read_hello(&mut std::io::Cursor::new(back), Role::Source, move_id).unwrap();
    (opening.finish(&back).unwrap(), receiving)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    /// One handshake in memory, step by step, so a test can change a hello in flight.
    struct Run {
        source_public: MoveKey,
        target: Keys,
        opening: Opening,
    }

    fn run(id: &str) -> Run {
        let source = Keys::generate().unwrap();
        let target = Keys::generate().unwrap();
        let source_public = source.public;
        let opening = open(source, &target.public, id).unwrap();
        Run {
            source_public,
            target,
            opening,
        }
    }

    fn read(bytes: &[u8], me: Role, id: &str) -> Result<Hello> {
        read_hello(&mut Cursor::new(bytes), me, id)
    }

    #[test]
    fn a_handshake_agrees_both_directions_from_both_encapsulations() {
        let Run {
            source_public,
            target,
            opening,
        } = run("m1");
        // The source's hello: magic, role, its key, its encapsulation to the target, the move id.
        assert_eq!(
            opening.hello.len(),
            8 + 1 + KEY_BYTES + hkem::ENC_BYTES + 1 + 2
        );
        assert_eq!(&opening.hello[..9], b"ICMOVE2\nS");
        let theirs = read(&opening.hello, Role::Target, "m1").unwrap();
        assert_eq!(theirs.public, source_public);
        let (back, mut receiving) = answer(&target, &theirs, &source_public, "m1").unwrap();
        assert_eq!(&back[..9], b"ICMOVE2\nT");
        let mut sending = opening
            .finish(&read(&back, Role::Source, "m1").unwrap())
            .unwrap();
        let record = sending.send.seal(Kind::Manifest, b"{}").unwrap();
        assert_eq!(
            receiving.receive.next(&mut Cursor::new(record)).unwrap(),
            (Kind::Manifest, b"{}".to_vec())
        );
        let record = receiving.send.seal(Kind::Ack, b"ready").unwrap();
        assert_eq!(
            sending.receive.next(&mut Cursor::new(record)).unwrap(),
            (Kind::Ack, b"ready".to_vec())
        );
    }

    #[test]
    fn records_round_trip_in_both_directions_and_end_authenticated() {
        let (mut source, mut target) = pair("m1");
        let mut wire = Vec::new();
        source.send.send(&mut wire, Kind::Manifest, b"{}").unwrap();
        source
            .send
            .send(&mut wire, Kind::Data, &vec![7u8; MAX_RECORD])
            .unwrap();
        source.send.end(&mut wire).unwrap();
        let mut read = Cursor::new(wire);
        assert_eq!(
            target.receive.next(&mut read).unwrap(),
            (Kind::Manifest, b"{}".to_vec())
        );
        let (kind, data) = target.receive.next(&mut read).unwrap();
        assert_eq!((kind, data.len()), (Kind::Data, MAX_RECORD));
        assert_eq!(
            target.receive.next(&mut read).unwrap(),
            (Kind::End, 2u64.to_be_bytes().to_vec())
        );

        let mut back = Vec::new();
        target.send.send(&mut back, Kind::Verdict, b"ok").unwrap();
        assert_eq!(
            source.receive.next(&mut Cursor::new(back)).unwrap(),
            (Kind::Verdict, b"ok".to_vec())
        );
    }

    #[test]
    fn the_record_framing_is_what_it_was() {
        // u32 big-endian length, then AES-256-GCM over the kind byte and the payload with a 16-byte tag; the nonce is
        // the record's counter, so the same record sealed second is different bytes.
        let (mut source, _) = pair("m1");
        let first = source.send.seal(Kind::Data, b"hello").unwrap();
        assert_eq!(first.len(), 4 + 1 + 5 + TAG_LEN);
        assert_eq!(&first[..4], &((1 + 5 + TAG_LEN) as u32).to_be_bytes());
        let second = source.send.seal(Kind::Data, b"hello").unwrap();
        assert_eq!(second.len(), first.len());
        assert_ne!(second, first);
        assert_eq!(nonce_bytes(258), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2]);
        assert_eq!(
            [Kind::Manifest, Kind::Ack, Kind::Note, Kind::End].map(Kind::byte),
            [1, 7, 8, 0x7f]
        );
    }

    #[test]
    fn a_changed_byte_is_refused() {
        let (mut source, mut target) = pair("m1");
        let mut wire = source.send.seal(Kind::Data, b"hello").unwrap();
        let last = wire.len() - 1;
        wire[last] ^= 1;
        assert!(target.receive.next(&mut Cursor::new(wire)).is_err());
    }

    #[test]
    fn reordered_and_replayed_records_are_refused() {
        let (mut source, mut target) = pair("m1");
        let first = source.send.seal(Kind::Data, b"one").unwrap();
        let second = source.send.seal(Kind::Data, b"two").unwrap();
        let mut swapped = second.clone();
        swapped.extend_from_slice(&first);
        assert!(target.receive.next(&mut Cursor::new(swapped)).is_err());

        let (mut source, mut target) = pair("m1");
        let first = source.send.seal(Kind::Data, b"one").unwrap();
        let mut twice = first.clone();
        twice.extend_from_slice(&first);
        let mut read = Cursor::new(twice);
        target.receive.next(&mut read).unwrap();
        assert!(target.receive.next(&mut read).is_err());
    }

    #[test]
    fn a_stream_cut_before_its_end_is_a_failure() {
        let (mut source, mut target) = pair("m1");
        let mut wire = Vec::new();
        source.send.send(&mut wire, Kind::Data, b"one").unwrap();
        let mut read = Cursor::new(wire.clone());
        target.receive.next(&mut read).unwrap();
        let error = target.receive.next(&mut read).unwrap_err();
        assert!(error.0.contains("stopped before its end"), "{}", error.0);
        // Cut inside a record.
        let (mut source, mut target) = pair("m1");
        let record = source.send.seal(Kind::Data, b"abcdef").unwrap();
        let cut = record[..record.len() - 3].to_vec();
        assert!(target
            .receive
            .next(&mut Cursor::new(cut))
            .unwrap_err()
            .0
            .contains("inside a record"));
    }

    #[test]
    fn a_dropped_record_makes_the_end_fail() {
        let (mut source, mut target) = pair("m1");
        let _dropped = source.send.seal(Kind::Data, b"one").unwrap();
        let mut wire = Vec::new();
        source.send.end(&mut wire).unwrap();
        // The END was sealed under counter 1, the receiver expects counter 0: it does not open.
        assert!(target.receive.next(&mut Cursor::new(wire)).is_err());
    }

    #[test]
    fn a_hello_naming_any_key_but_the_one_handed_over_is_refused_on_both_sides() {
        // The target was handed another source key than the one that greets it.
        let Run {
            target, opening, ..
        } = run("m1");
        let stranger = Keys::generate().unwrap().public;
        let theirs = read(&opening.hello, Role::Target, "m1").unwrap();
        let error = answer(&target, &theirs, &stranger, "m1").err().unwrap();
        assert!(
            error.0.contains("not the one this move was set up with"),
            "{}",
            error.0
        );
        // The source hears back from a target whose key is not the one it encapsulated to.
        let Run {
            source_public,
            opening,
            ..
        } = run("m1");
        let impostor = Keys::generate().unwrap();
        let (enc, _) = hkem::encapsulate(
            &hkem::PublicKey::from_bytes(&source_public).unwrap(),
            b"anything",
            INFO_TO_SOURCE,
        )
        .unwrap();
        let back = hello(Role::Target, "m1", &impostor.public, &enc);
        let error = opening
            .finish(&read(&back, Role::Source, "m1").unwrap())
            .err()
            .unwrap();
        assert!(
            error.0.contains("not the one this move was set up with"),
            "{}",
            error.0
        );
    }

    #[test]
    fn an_impostor_replaying_the_right_key_derives_nothing() {
        // A stranger that knows the source's public key (it is no secret) greets with it, encapsulating to the target
        // as the source would: without the source's private key it cannot open the target's encapsulation back, so its
        // keys differ and the target's first record does not open for it, nor does its manifest for the target.
        let source_public = Keys::generate().unwrap().public;
        let target = Keys::generate().unwrap();
        let stranger = Keys::generate().unwrap();
        let context = context("m1", &target.public, &source_public);
        let (enc, to_target) = hkem::encapsulate(
            &hkem::PublicKey::from_bytes(&target.public).unwrap(),
            &context,
            INFO_TO_TARGET,
        )
        .unwrap();
        let forged = hello(Role::Source, "m1", &source_public, &enc);
        let theirs = read(&forged, Role::Target, "m1").unwrap();
        let (back, mut receiving) = answer(&target, &theirs, &source_public, "m1").unwrap();
        let back = read(&back, Role::Source, "m1").unwrap();
        // Its best guess at the other key: opening the target's encapsulation with its own keys.
        let guess = stranger
            .pair
            .decapsulate(&back.enc, &context, INFO_TO_SOURCE)
            .unwrap();
        let mut forging = session(Role::Source, &to_target, &guess, &context).unwrap();
        let ack = receiving.send.seal(Kind::Ack, b"ready").unwrap();
        assert!(forging.receive.next(&mut Cursor::new(ack)).is_err());
        let manifest = forging.send.seal(Kind::Manifest, b"{}").unwrap();
        assert!(receiving.receive.next(&mut Cursor::new(manifest)).is_err());
    }

    #[test]
    fn a_tampered_encapsulation_agrees_on_nothing() {
        // Any changed byte of either half of the source's encapsulation, X25519's or ML-KEM's: the target either
        // refuses it outright (a low-order point) or derives other keys, and the first record fails.
        for at in [0usize, 31, 32 + 100, hkem::ENC_BYTES - 1] {
            let Run {
                source_public,
                target,
                opening,
            } = run("m1");
            let mut changed = opening.hello.clone();
            changed[9 + KEY_BYTES + at] ^= 1;
            let theirs = read(&changed, Role::Target, "m1").unwrap();
            let Ok((back, mut receiving)) = answer(&target, &theirs, &source_public, "m1") else {
                continue;
            };
            let mut sending = opening
                .finish(&read(&back, Role::Source, "m1").unwrap())
                .unwrap();
            let ack = receiving.send.seal(Kind::Ack, b"ready").unwrap();
            assert!(sending.receive.next(&mut Cursor::new(ack)).is_err(), "{at}");
            let manifest = sending.send.seal(Kind::Manifest, b"{}").unwrap();
            assert!(
                receiving.receive.next(&mut Cursor::new(manifest)).is_err(),
                "{at}"
            );
        }
        // And the target's encapsulation back to the source.
        let Run {
            source_public,
            target,
            opening,
        } = run("m1");
        let theirs = read(&opening.hello, Role::Target, "m1").unwrap();
        let (mut back, mut receiving) = answer(&target, &theirs, &source_public, "m1").unwrap();
        back[9 + KEY_BYTES + 500] ^= 1;
        let mut sending = opening
            .finish(&read(&back, Role::Source, "m1").unwrap())
            .unwrap();
        let ack = receiving.send.seal(Kind::Ack, b"ready").unwrap();
        assert!(sending.receive.next(&mut Cursor::new(ack)).is_err());
    }

    #[test]
    fn keys_of_another_move_do_not_open() {
        let (mut source, _) = pair("m1");
        let (_, mut other_move) = pair("m2");
        let record = source.send.seal(Kind::Data, b"x").unwrap();
        assert!(other_move.receive.next(&mut Cursor::new(record)).is_err());
        // The same keys and hellos read for another move are refused before any agreement.
        let Run { opening, .. } = run("m1");
        assert!(read(&opening.hello, Role::Target, "m2").is_err());
    }

    #[test]
    fn a_record_does_not_open_in_the_direction_it_was_not_sealed_for() {
        let (mut source, _target) = pair("m1");
        let record = source.send.seal(Kind::Verdict, b"up").unwrap();
        // The source's own receive key is the target-to-source one.
        assert!(source.receive.next(&mut Cursor::new(record)).is_err());
    }

    #[test]
    fn hellos_name_role_move_and_key() {
        let Run {
            source_public,
            opening,
            ..
        } = run("move-1");
        let said = opening.hello;
        assert_eq!(
            read(&said, Role::Target, "move-1").unwrap().public,
            source_public
        );
        assert!(read(&said, Role::Source, "move-1").is_err());
        assert!(read(&said, Role::Target, "move-2").is_err());
        assert!(read(&said[..said.len() - 1], Role::Target, "move-1").is_err());
        let probe = b"GET / HTTP/1.1\r\n\r\n".repeat(4);
        assert!(read(&probe, Role::Target, "m")
            .err()
            .unwrap()
            .0
            .contains("not an ic"));
        let old = [b"ICMOVE1\nS".as_slice(), &[0u8; 33]].concat();
        assert!(read(&old, Role::Target, "m")
            .err()
            .unwrap()
            .0
            .contains("too old"));
    }

    #[test]
    fn a_handshake_with_the_wrong_expected_key_sends_nothing_sealed() {
        use std::net::{TcpListener, TcpStream};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let source = Keys::generate().unwrap();
        let target = Keys::generate().unwrap();
        let stranger = Keys::generate().unwrap().public;
        let target_public = target.public;
        let accepting = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            target_handshake(&mut stream, &target, "m", || Ok(stranger)).map(|_| ())
        });
        let mut stream = TcpStream::connect(address).unwrap();
        // The target sends nothing back, so the source hears the connection close instead of a hello.
        let ours = source_handshake(&mut stream, source, "m", &target_public);
        let theirs = accepting.join().unwrap().unwrap_err();
        assert!(
            theirs.0.contains("not the one this move was set up with"),
            "{}",
            theirs.0
        );
        assert!(ours.is_err());
    }

    #[test]
    fn a_handshake_over_a_socket_agrees() {
        use std::net::{TcpListener, TcpStream};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let source = Keys::generate().unwrap();
        let target = Keys::generate().unwrap();
        let (source_public, target_public) = (source.public, target.public);
        let accepting = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut session =
                target_handshake(&mut stream, &target, "m", || Ok(source_public)).unwrap();
            session.send.send(&mut stream, Kind::Ack, b"ready").unwrap();
            session.receive.next(&mut stream).unwrap()
        });
        let mut stream = TcpStream::connect(address).unwrap();
        let mut session = source_handshake(&mut stream, source, "m", &target_public).unwrap();
        assert_eq!(
            session.receive.next(&mut stream).unwrap(),
            (Kind::Ack, b"ready".to_vec())
        );
        session
            .send
            .send(&mut stream, Kind::Manifest, b"{}")
            .unwrap();
        assert_eq!(accepting.join().unwrap(), (Kind::Manifest, b"{}".to_vec()));
    }

    #[test]
    fn keys_travel_as_base64url() {
        let keys = Keys::generate().unwrap();
        let text = encode_key(&keys.public);
        assert_eq!(text.len(), 2134);
        assert!(!text.contains('=') && !text.contains('+') && !text.contains('/'));
        assert_eq!(decode_key(&text), Some(keys.public));
        assert_eq!(decode_key(&format!(" {text}\n")), Some(keys.public));
        assert_eq!(decode_key("abc"), None);
        // A 32-byte X25519 key, what an ic from before 2026-12-01 hands over, is no move key now, and is told apart.
        assert_eq!(decode_key(&text[..43]), None);
        assert!(is_classical_key(&text[..43]));
        assert!(!is_classical_key(&text) && !is_classical_key("abc") && !is_classical_key("!"));
        assert_eq!(decode_key(&format!("{text}AA")), None);
    }
}
