// The whole C surface Blood sees of AWS-LC: one call per operation, every buffer with its length, nothing kept between
// calls. TLS keeps sessions, and has a surface of its own in tls.h. Each function checks the lengths itself, so a wrong one in Blood is an answer of 0 and never a stray read.
#ifndef INTENTIC_AWSLC_SHIM_H
#define INTENTIC_AWSLC_SHIM_H
#include <stddef.h>
#include <stdint.h>

int32_t itc_random(uint8_t *out, size_t out_len);
int32_t itc_sha256(const uint8_t *in, size_t in_len, uint8_t *out, size_t out_len);
int32_t itc_sha512(const uint8_t *in, size_t in_len, uint8_t *out, size_t out_len);
// A hash taken in pieces. The state is the caller's, of ITC_SHA256_STATE bytes, and `finish` leaves it as it was, so
// the caller can go on from there.
enum { ITC_SHA256_STATE = 112 };
int32_t itc_sha256_start(uint8_t *state, size_t state_len);
int32_t itc_sha256_more(uint8_t *state, size_t state_len, const uint8_t *in, size_t in_len);
int32_t itc_sha256_finish(const uint8_t *state, size_t state_len, uint8_t *out, size_t out_len);
int32_t itc_hmac_sha256(const uint8_t *key, size_t key_len, const uint8_t *in, size_t in_len, uint8_t *out,
                        size_t out_len);
int32_t itc_pbkdf2_sha256(const uint8_t *password, size_t password_len, const uint8_t *salt, size_t salt_len,
                          uint32_t iterations, uint8_t *out, size_t out_len);
int32_t itc_hkdf_sha256(const uint8_t *ikm, size_t ikm_len, const uint8_t *salt, size_t salt_len, const uint8_t *info,
                        size_t info_len, uint8_t *out, size_t out_len);
int32_t itc_same(const uint8_t *a, size_t a_len, const uint8_t *b, size_t b_len);

int32_t itc_x25519_keypair(uint8_t *public_key, size_t public_len, uint8_t *secret, size_t secret_len);
int32_t itc_x25519_public(const uint8_t *secret, size_t secret_len, uint8_t *public_key, size_t public_len);
int32_t itc_x25519_agree(const uint8_t *secret, size_t secret_len, const uint8_t *peer, size_t peer_len, uint8_t *out,
                         size_t out_len);

int32_t itc_mlkem1024_keypair(uint8_t *public_key, size_t public_len, uint8_t *secret, size_t secret_len);
int32_t itc_mlkem1024_encapsulate(const uint8_t *public_key, size_t public_len, uint8_t *ciphertext,
                                  size_t ciphertext_len, uint8_t *shared, size_t shared_len);
int32_t itc_mlkem1024_decapsulate(const uint8_t *secret, size_t secret_len, const uint8_t *ciphertext,
                                  size_t ciphertext_len, uint8_t *shared, size_t shared_len);

int32_t itc_aes256gcm_seal(const uint8_t *key, size_t key_len, const uint8_t *nonce, size_t nonce_len,
                           const uint8_t *aad, size_t aad_len, const uint8_t *plain, size_t plain_len, uint8_t *out,
                           size_t out_len);
int32_t itc_aes256gcm_open(const uint8_t *key, size_t key_len, const uint8_t *nonce, size_t nonce_len,
                           const uint8_t *aad, size_t aad_len, const uint8_t *sealed, size_t sealed_len, uint8_t *out,
                           size_t out_len);

// `secret` is the 32-byte seed of RFC 8032.
int32_t itc_ed25519_public(const uint8_t *secret, size_t secret_len, uint8_t *public_key, size_t public_len);
int32_t itc_ed25519_sign(const uint8_t *secret, size_t secret_len, const uint8_t *message, size_t message_len,
                         uint8_t *signature, size_t signature_len);
int32_t itc_ed25519_verify(const uint8_t *public_key, size_t public_len, const uint8_t *message, size_t message_len,
                           const uint8_t *signature, size_t signature_len);
// ECDSA over SHA-256 on P-256, as WebCrypto signs it: the key by its two coordinates of 32 bytes each, the signature as r and s
// one after the other. A point that is not on the curve is no key.
int32_t itc_p256_verify(const uint8_t *x, size_t x_len, const uint8_t *y, size_t y_len, const uint8_t *message,
                        size_t message_len, const uint8_t *signature, size_t signature_len);
int32_t itc_mldsa87_verify(const uint8_t *public_key, size_t public_len, const uint8_t *message, size_t message_len,
                           const uint8_t *signature, size_t signature_len);

// The first block of a PEM text with that label, decoded into `out`. A block is never longer than its text.
int32_t itc_pem_first(const uint8_t *pem, size_t pem_len, const uint8_t *label, size_t label_len, uint8_t *out,
                      size_t out_len, uint64_t *wrote);
// The first and last second a DER certificate is valid, since 1970.
int32_t itc_certificate_dates(const uint8_t *der, size_t der_len, int64_t *from, int64_t *until);
// Makes a key and a certificate for it, both PEM. `names` are the subjectAltName's, each after a length byte; one that
// is an address goes in as one. `kind` is the key: 0 P-256, 1 Ed25519, 2 RSA of 2048 bits. `flaw` is what a client has
// to refuse it for: 0 nothing, 1 a key of RSA with 1024 bits, 2 a signature over SHA-1, 3 good for clients alone. With
// no issuer the certificate signs itself.
int32_t itc_certificate_issue(const uint8_t *names, size_t names_len, int64_t from, int64_t until, int32_t kind,
                              int32_t authority, int32_t flaw, const uint8_t *issuer, size_t issuer_len,
                              const uint8_t *issuer_key, size_t issuer_key_len, uint8_t *certificate, size_t certificate_len,
                              uint64_t *certificate_wrote, uint8_t *key, size_t key_len, uint64_t *key_wrote);
#endif
