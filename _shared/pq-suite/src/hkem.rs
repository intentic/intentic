//! hkem/1: public-key encryption that holds while either X25519 or ML-KEM-1024 does.
//!
//! ```text
//! ikm  = ss_mlkem ‖ ss_x25519
//! salt = SHA-256("intentic-hkem/1\0" ‖ ct_x25519 ‖ pk_x25519 ‖ SHA-256(ct_mlkem) ‖ SHA-256(pk_mlkem) ‖ SHA-256(context))
//! key  = HKDF-SHA256(ikm, salt, info, 32)
//! ```
//!
//! The salt binds both ciphertexts and both receiver keys into the key, and `context` is the caller's transcript; `info`
//! names the use. A sealed message is that key's AES-256-GCM over the plaintext with `context` as associated data.
//!
//! Shared secrets and derived keys are `Zeroizing`, wiped where they are dropped. A move may still leave a copy on the
//! stack, which Rust gives no way to reach.

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::agreement::{self, PrivateKey, UnparsedPublicKey, X25519};
use aws_lc_rs::digest::{SHA256, digest};
use aws_lc_rs::hkdf::{HKDF_SHA256, KeyType, Salt};
use aws_lc_rs::kem::{Ciphertext, DecapsulationKey, EncapsulationKey, ML_KEM_1024};
use aws_lc_rs::rand;
use zeroize::Zeroizing;

use crate::Error;

/// The suite's name, as formats that carry it spell it.
pub const SUITE: &str = "hkem/1";
pub const X25519_BYTES: usize = 32;
pub const MLKEM1024_PUBLIC_BYTES: usize = 1568;
pub const MLKEM1024_SECRET_BYTES: usize = 3168;
pub const MLKEM1024_CIPHERTEXT_BYTES: usize = 1568;
/// A public key on the wire: X25519's 32 bytes, then ML-KEM-1024's encapsulation key.
pub const PUBLIC_BYTES: usize = X25519_BYTES + MLKEM1024_PUBLIC_BYTES;
/// An encapsulation on the wire: the ephemeral X25519 key, then the ML-KEM-1024 ciphertext.
pub const ENC_BYTES: usize = X25519_BYTES + MLKEM1024_CIPHERTEXT_BYTES;
pub const KEY_BYTES: usize = 32;
pub const NONCE_BYTES: usize = 12;
pub const TAG_BYTES: usize = 16;
/// Where FIPS 203's expanded decapsulation key holds its encapsulation key: after the K-PKE secret, before H(ek) and z.
const KEM_PUBLIC_AT: usize = 1536;
const SALT_LABEL: &[u8] = b"intentic-hkem/1\0";

/// A receiver's public key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublicKey {
    pub x25519: [u8; X25519_BYTES],
    pub mlkem1024: Vec<u8>,
}

impl PublicKey {
    /// The key as one string of bytes, X25519's first.
    #[must_use]
    pub fn to_bytes(&self) -> Vec<u8> {
        [self.x25519.as_slice(), &self.mlkem1024].concat()
    }

    /// The key a wire field's bytes stand for.
    ///
    /// # Errors
    /// `Malformed` when they are not exactly [`PUBLIC_BYTES`] long.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Error> {
        if bytes.len() != PUBLIC_BYTES {
            return Err(Error::Malformed("hkem/1 public key"));
        }
        let (x, kem) = bytes.split_at(X25519_BYTES);
        Ok(Self {
            x25519: x
                .try_into()
                .map_err(|_| Error::Malformed("hkem/1 public key"))?,
            mlkem1024: kem.to_vec(),
        })
    }
}

/// What a sender sends for one agreement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Encapsulation {
    pub x25519: [u8; X25519_BYTES],
    pub mlkem1024: Vec<u8>,
}

impl Encapsulation {
    /// The encapsulation as one string of bytes, X25519's first.
    #[must_use]
    pub fn to_bytes(&self) -> Vec<u8> {
        [self.x25519.as_slice(), &self.mlkem1024].concat()
    }

    /// The encapsulation a wire field's bytes stand for.
    ///
    /// # Errors
    /// `Malformed` when they are not exactly [`ENC_BYTES`] long.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Error> {
        if bytes.len() != ENC_BYTES {
            return Err(Error::Malformed("hkem/1 encapsulation"));
        }
        let (x, kem) = bytes.split_at(X25519_BYTES);
        Ok(Self {
            x25519: x
                .try_into()
                .map_err(|_| Error::Malformed("hkem/1 encapsulation"))?,
            mlkem1024: kem.to_vec(),
        })
    }
}

/// A receiver's key pair: what it publishes, and the two secret keys it opens with.
pub struct KeyPair {
    public: PublicKey,
    x25519: PrivateKey,
    mlkem1024: DecapsulationKey,
}

impl KeyPair {
    /// A fresh key pair from the operating system's randomness.
    ///
    /// # Errors
    /// `Crypto` on an internal failure.
    pub fn generate() -> Result<Self, Error> {
        let x25519 = PrivateKey::generate(&X25519)?;
        let mlkem1024 = DecapsulationKey::generate(&ML_KEM_1024)?;
        let public = PublicKey {
            x25519: x25519_public(&x25519)?,
            mlkem1024: mlkem1024
                .encapsulation_key()?
                .key_bytes()?
                .as_ref()
                .to_vec(),
        };
        Ok(Self {
            public,
            x25519,
            mlkem1024,
        })
    }

    /// A key pair from its stored parts: the X25519 secret, ML-KEM-1024's expanded decapsulation key and the public key
    /// they pair with.
    ///
    /// # Errors
    /// `Malformed` or `Crypto` when a part is the wrong length, the X25519 secret is not the public key's, or the ML-KEM
    /// one does not hold the public key. Damage elsewhere in the ML-KEM secret shows when nothing opens.
    pub fn from_parts(
        x25519_secret: &[u8],
        mlkem1024_secret: &[u8],
        public: PublicKey,
    ) -> Result<Self, Error> {
        let x25519 = PrivateKey::from_private_key(&X25519, x25519_secret)
            .map_err(|_| Error::Malformed("hkem/1 X25519 secret"))?;
        if x25519_public(&x25519)? != public.x25519 {
            return Err(Error::Malformed(
                "hkem/1 key pair: the X25519 secret is not the public key's",
            ));
        }
        if mlkem1024_secret.len() != MLKEM1024_SECRET_BYTES {
            return Err(Error::Malformed("hkem/1 ML-KEM-1024 secret"));
        }
        if mlkem1024_secret[KEM_PUBLIC_AT..KEM_PUBLIC_AT + MLKEM1024_PUBLIC_BYTES]
            != public.mlkem1024
        {
            return Err(Error::Malformed(
                "hkem/1 key pair: the ML-KEM-1024 secret is not the public key's",
            ));
        }
        let mlkem1024 = DecapsulationKey::new(&ML_KEM_1024, mlkem1024_secret)?;
        Ok(Self {
            public,
            x25519,
            mlkem1024,
        })
    }

    /// The public key to publish.
    #[must_use]
    pub fn public(&self) -> &PublicKey {
        &self.public
    }

    /// The key a sender derived for this agreement, context and info.
    ///
    /// # Errors
    /// `Malformed` for an encapsulation of the wrong shape, `Crypto` for a low-order point. A wrong ML-KEM ciphertext
    /// yields a wrong key rather than an error; the AEAD refuses it downstream.
    pub fn decapsulate(
        &self,
        enc: &Encapsulation,
        context: &[u8],
        info: &str,
    ) -> Result<Zeroizing<[u8; KEY_BYTES]>, Error> {
        if enc.mlkem1024.len() != MLKEM1024_CIPHERTEXT_BYTES {
            return Err(Error::Malformed("hkem/1 ML-KEM-1024 ciphertext"));
        }
        let ss_kem = self
            .mlkem1024
            .decapsulate(Ciphertext::from(enc.mlkem1024.as_slice()))?;
        let ss_x = agree(&self.x25519, &enc.x25519)?;
        Ok(combine(
            shared(ss_kem.as_ref())?,
            &ss_x,
            enc,
            &self.public,
            context,
            info,
        ))
    }

    /// The plaintext of a sealed message.
    ///
    /// # Errors
    /// `Crypto` when it is not for this key, context and info, or a byte was changed.
    pub fn open(&self, sealed: &Sealed, context: &[u8], info: &str) -> Result<Vec<u8>, Error> {
        let key = self.decapsulate(&sealed.enc, context, info)?;
        let mut buffer = sealed.ciphertext.clone();
        let length = aead(&key)?
            .open_in_place(
                Nonce::assume_unique_for_key(sealed.nonce),
                Aad::from(context),
                &mut buffer,
            )?
            .len();
        buffer.truncate(length);
        Ok(buffer)
    }
}

fn x25519_public(key: &PrivateKey) -> Result<[u8; X25519_BYTES], Error> {
    key.compute_public_key()?
        .as_ref()
        .try_into()
        .map_err(|_| Error::Crypto)
}

fn shared(secret: &[u8]) -> Result<&[u8; 32], Error> {
    secret.try_into().map_err(|_| Error::Crypto)
}

fn agree(mine: &PrivateKey, theirs: &[u8; X25519_BYTES]) -> Result<Zeroizing<[u8; 32]>, Error> {
    agreement::agree(
        mine,
        UnparsedPublicKey::new(&X25519, theirs),
        Error::Crypto,
        |secret| shared(secret).map(|bytes| Zeroizing::new(*bytes)),
    )
}

struct Len32;

impl KeyType for Len32 {
    fn len(&self) -> usize {
        KEY_BYTES
    }
}

/// The salt: every ciphertext and receiver key the secrets came from, and the caller's context.
#[must_use]
pub fn salt(enc: &Encapsulation, to: &PublicKey, context: &[u8]) -> [u8; 32] {
    let bytes = [
        SALT_LABEL,
        &enc.x25519,
        &to.x25519,
        digest(&SHA256, &enc.mlkem1024).as_ref(),
        digest(&SHA256, &to.mlkem1024).as_ref(),
        digest(&SHA256, context).as_ref(),
    ]
    .concat();
    let mut out = [0u8; 32];
    out.copy_from_slice(digest(&SHA256, &bytes).as_ref());
    out
}

/// The key from both shared secrets: HKDF-SHA256 over `ss_mlkem ‖ ss_x25519` with [`salt`] and `info`.
#[must_use]
pub fn combine(
    ss_kem: &[u8; 32],
    ss_x: &[u8; 32],
    enc: &Encapsulation,
    to: &PublicKey,
    context: &[u8],
    info: &str,
) -> Zeroizing<[u8; KEY_BYTES]> {
    let mut ikm = Zeroizing::new([0u8; 64]);
    ikm[..32].copy_from_slice(ss_kem);
    ikm[32..].copy_from_slice(ss_x);
    let mut key = Zeroizing::new([0u8; KEY_BYTES]);
    let info = [info.as_bytes()];
    // HKDF-SHA256 expands up to 8160 bytes, so 32 never fails.
    Salt::new(HKDF_SHA256, &salt(enc, to, context))
        .extract(ikm.as_slice())
        .expand(&info, Len32)
        .and_then(|okm| okm.fill(key.as_mut_slice()))
        .unwrap_or_else(|_| unreachable!("HKDF-SHA256 expands 32 bytes"));
    key
}

/// A fresh agreement to `to`: what to send, and the key both sides will hold.
///
/// # Errors
/// `Malformed` or `Crypto` for a receiver key of the wrong shape or a low-order X25519 point.
pub fn encapsulate(
    to: &PublicKey,
    context: &[u8],
    info: &str,
) -> Result<(Encapsulation, Zeroizing<[u8; KEY_BYTES]>), Error> {
    if to.mlkem1024.len() != MLKEM1024_PUBLIC_BYTES {
        return Err(Error::Malformed("hkem/1 ML-KEM-1024 key"));
    }
    let ephemeral = PrivateKey::generate(&X25519)?;
    let (ciphertext, ss_kem) = EncapsulationKey::new(&ML_KEM_1024, &to.mlkem1024)?.encapsulate()?;
    let enc = Encapsulation {
        x25519: x25519_public(&ephemeral)?,
        mlkem1024: ciphertext.as_ref().to_vec(),
    };
    let ss_x = agree(&ephemeral, &to.x25519)?;
    let key = combine(shared(ss_kem.as_ref())?, &ss_x, &enc, to, context, info);
    Ok((enc, key))
}

/// One sealed message: the agreement, the nonce, and the ciphertext with its tag at the end.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sealed {
    pub enc: Encapsulation,
    pub nonce: [u8; NONCE_BYTES],
    pub ciphertext: Vec<u8>,
}

/// Seals `plaintext` to `to` under a key used once, `context` as associated data.
///
/// # Errors
/// As [`encapsulate`], or `Crypto` on an internal failure.
pub fn seal(to: &PublicKey, plaintext: &[u8], context: &[u8], info: &str) -> Result<Sealed, Error> {
    let (enc, key) = encapsulate(to, context, info)?;
    let mut nonce = [0u8; NONCE_BYTES];
    rand::fill(&mut nonce)?;
    // Room for the tag from the start: growing would free a copy of the plaintext as it is.
    let mut ciphertext = Vec::with_capacity(plaintext.len() + TAG_BYTES);
    ciphertext.extend_from_slice(plaintext);
    aead(&key)?.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::from(context),
        &mut ciphertext,
    )?;
    Ok(Sealed {
        enc,
        nonce,
        ciphertext,
    })
}

fn aead(key: &[u8; KEY_BYTES]) -> Result<LessSafeKey, Error> {
    Ok(LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_sides_derive_one_key_for_one_context() {
        let keys = KeyPair::generate().unwrap();
        let (enc, key) = encapsulate(keys.public(), b"ctx", "intentic-test/v1").unwrap();
        assert_eq!(
            keys.decapsulate(&enc, b"ctx", "intentic-test/v1").unwrap(),
            key
        );
        assert_ne!(
            keys.decapsulate(&enc, b"other", "intentic-test/v1")
                .unwrap(),
            key
        );
        assert_ne!(
            keys.decapsulate(&enc, b"ctx", "intentic-test/v2").unwrap(),
            key
        );
    }

    #[test]
    fn a_sealed_message_opens_once_for_its_receiver_and_context() {
        let keys = KeyPair::generate().unwrap();
        let other = KeyPair::generate().unwrap();
        let sealed = seal(keys.public(), b"attack at dawn", b"ctx", "intentic-test/v1").unwrap();
        assert_eq!(
            keys.open(&sealed, b"ctx", "intentic-test/v1").unwrap(),
            b"attack at dawn"
        );
        assert_eq!(
            other.open(&sealed, b"ctx", "intentic-test/v1"),
            Err(Error::Crypto)
        );
        assert_eq!(
            keys.open(&sealed, b"ctx2", "intentic-test/v1"),
            Err(Error::Crypto)
        );
        let mut changed = sealed.clone();
        changed.ciphertext[0] ^= 1;
        assert_eq!(
            keys.open(&changed, b"ctx", "intentic-test/v1"),
            Err(Error::Crypto)
        );
    }

    #[test]
    fn every_box_has_its_own_keys_and_nonce() {
        let keys = KeyPair::generate().unwrap();
        let one = seal(keys.public(), b"twice", b"ctx", "i").unwrap();
        let two = seal(keys.public(), b"twice", b"ctx", "i").unwrap();
        assert_ne!(one.enc.x25519, two.enc.x25519);
        assert_ne!(one.enc.mlkem1024, two.enc.mlkem1024);
        assert_ne!(one.nonce, two.nonce);
        assert_ne!(one.ciphertext, two.ciphertext);
    }

    #[test]
    fn a_receiver_key_no_pair_has_is_refused() {
        let keys = KeyPair::generate().unwrap();
        let agreed = |to: PublicKey| encapsulate(&to, b"", "i").is_ok();
        assert!(agreed(keys.public().clone()));
        // A low-order point: whatever the ephemeral key, the X25519 secret would be zero.
        assert!(!agreed(PublicKey {
            x25519: [0; 32],
            ..keys.public().clone()
        }));
        // Coefficients of 4095, past ML-KEM's modulus.
        assert!(!agreed(PublicKey {
            mlkem1024: vec![0xff; MLKEM1024_PUBLIC_BYTES],
            ..keys.public().clone()
        }));
        assert!(!agreed(PublicKey {
            mlkem1024: keys.public().mlkem1024[1..].to_vec(),
            ..keys.public().clone()
        }));
    }

    #[test]
    fn a_low_order_point_and_wrong_lengths_are_refused() {
        let keys = KeyPair::generate().unwrap();
        let (mut enc, _) = encapsulate(keys.public(), b"", "i").unwrap();
        enc.x25519 = [0u8; 32];
        assert_eq!(keys.decapsulate(&enc, b"", "i"), Err(Error::Crypto));
        assert!(PublicKey::from_bytes(&[0u8; PUBLIC_BYTES - 1]).is_err());
        assert!(Encapsulation::from_bytes(&[0u8; ENC_BYTES + 1]).is_err());
        let round = PublicKey::from_bytes(&keys.public().to_bytes()).unwrap();
        assert_eq!(&round, keys.public());
    }
}
