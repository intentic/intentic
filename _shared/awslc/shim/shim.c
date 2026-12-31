#include "shim.h"

#include <string.h>

#include <openssl/aead.h>
#include <openssl/bn.h>
#include <openssl/curve25519.h>
#include <openssl/digest.h>
#include <openssl/ec_key.h>
#include <openssl/ecdsa.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/hkdf.h>
#include <openssl/mem.h>
#include <openssl/nid.h>
#include <openssl/rand.h>
#include <openssl/sha.h>

enum {
  MLKEM1024_PUBLIC = 1568,
  MLKEM1024_SECRET = 3168,
  MLKEM1024_CIPHERTEXT = 1568,
  MLKEM_SHARED = 32,
  MLDSA87_PUBLIC = 2592,
  MLDSA87_SIGNATURE = 4627,
  GCM_KEY = 32,
  GCM_NONCE = 12,
  GCM_TAG = 16,
};

// AWS-LC queues an error per thread for each failure; nobody here reads that queue, so it is emptied with the answer.
static int32_t answer(int ok) {
  if (!ok) ERR_clear_error();
  return ok ? 1 : 0;
}

int32_t itc_random(uint8_t *out, size_t out_len) { return answer(RAND_bytes(out, out_len)); }

int32_t itc_sha256(const uint8_t *in, size_t in_len, uint8_t *out, size_t out_len) {
  return out_len == SHA256_DIGEST_LENGTH && SHA256(in, in_len, out) != NULL;
}

int32_t itc_sha512(const uint8_t *in, size_t in_len, uint8_t *out, size_t out_len) {
  return out_len == SHA512_DIGEST_LENGTH && SHA512(in, in_len, out) != NULL;
}

_Static_assert(sizeof(SHA256_CTX) == ITC_SHA256_STATE, "the state Blood holds is SHA256_CTX");

int32_t itc_sha256_start(uint8_t *state, size_t state_len) {
  SHA256_CTX ctx;
  if (state_len != sizeof ctx || !SHA256_Init(&ctx)) return 0;
  memcpy(state, &ctx, sizeof ctx);
  return 1;
}

int32_t itc_sha256_more(uint8_t *state, size_t state_len, const uint8_t *in, size_t in_len) {
  SHA256_CTX ctx;
  if (state_len != sizeof ctx) return 0;
  // Through a copy, because Blood's bytes need not be aligned for it.
  memcpy(&ctx, state, sizeof ctx);
  int ok = SHA256_Update(&ctx, in, in_len);
  memcpy(state, &ctx, sizeof ctx);
  OPENSSL_cleanse(&ctx, sizeof ctx);
  return ok;
}

int32_t itc_sha256_finish(const uint8_t *state, size_t state_len, uint8_t *out, size_t out_len) {
  SHA256_CTX ctx;
  if (state_len != sizeof ctx || out_len != SHA256_DIGEST_LENGTH) return 0;
  memcpy(&ctx, state, sizeof ctx);
  return SHA256_Final(out, &ctx);
}

int32_t itc_hmac_sha256(const uint8_t *key, size_t key_len, const uint8_t *in, size_t in_len, uint8_t *out,
                        size_t out_len) {
  // A null key means "the last one" to AWS-LC, and Blood may pass one for an empty key.
  return out_len == SHA256_DIGEST_LENGTH &&
         answer(HMAC(EVP_sha256(), key_len == 0 ? (const uint8_t *)"" : key, key_len, in, in_len, out, NULL) != NULL);
}

int32_t itc_pbkdf2_sha256(const uint8_t *password, size_t password_len, const uint8_t *salt, size_t salt_len,
                          uint32_t iterations, uint8_t *out, size_t out_len) {
  return iterations != 0 && answer(PKCS5_PBKDF2_HMAC((const char *)password, password_len, salt, salt_len, iterations,
                                                     EVP_sha256(), out_len, out));
}

int32_t itc_hkdf_sha256(const uint8_t *ikm, size_t ikm_len, const uint8_t *salt, size_t salt_len, const uint8_t *info,
                        size_t info_len, uint8_t *out, size_t out_len) {
  return answer(HKDF(out, out_len, EVP_sha256(), ikm, ikm_len, salt, salt_len, info, info_len));
}

int32_t itc_same(const uint8_t *a, size_t a_len, const uint8_t *b, size_t b_len) {
  return a_len == b_len && CRYPTO_memcmp(a, b, a_len) == 0;
}

int32_t itc_x25519_keypair(uint8_t *public_key, size_t public_len, uint8_t *secret, size_t secret_len) {
  if (public_len != X25519_PUBLIC_VALUE_LEN || secret_len != X25519_PRIVATE_KEY_LEN) return 0;
  X25519_keypair(public_key, secret);
  return 1;
}

int32_t itc_x25519_public(const uint8_t *secret, size_t secret_len, uint8_t *public_key, size_t public_len) {
  if (public_len != X25519_PUBLIC_VALUE_LEN || secret_len != X25519_PRIVATE_KEY_LEN) return 0;
  X25519_public_from_private(public_key, secret);
  return 1;
}

int32_t itc_x25519_agree(const uint8_t *secret, size_t secret_len, const uint8_t *peer, size_t peer_len, uint8_t *out,
                         size_t out_len) {
  if (secret_len != X25519_PRIVATE_KEY_LEN || peer_len != X25519_PUBLIC_VALUE_LEN || out_len != X25519_SHARED_KEY_LEN)
    return 0;
  // 0 for a low-order point, whose shared secret is all zeros.
  return answer(X25519(out, secret, peer));
}

int32_t itc_mlkem1024_keypair(uint8_t *public_key, size_t public_len, uint8_t *secret, size_t secret_len) {
  if (public_len != MLKEM1024_PUBLIC || secret_len != MLKEM1024_SECRET) return 0;
  EVP_PKEY *key = NULL;
  EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_id(EVP_PKEY_KEM, NULL);
  int ok = ctx != NULL && EVP_PKEY_CTX_kem_set_params(ctx, NID_MLKEM1024) && EVP_PKEY_keygen_init(ctx) &&
           EVP_PKEY_keygen(ctx, &key) && EVP_PKEY_get_raw_public_key(key, public_key, &public_len) &&
           public_len == MLKEM1024_PUBLIC && EVP_PKEY_get_raw_private_key(key, secret, &secret_len) &&
           secret_len == MLKEM1024_SECRET;
  EVP_PKEY_free(key);
  EVP_PKEY_CTX_free(ctx);
  return answer(ok);
}

int32_t itc_mlkem1024_encapsulate(const uint8_t *public_key, size_t public_len, uint8_t *ciphertext,
                                  size_t ciphertext_len, uint8_t *shared, size_t shared_len) {
  if (public_len != MLKEM1024_PUBLIC || ciphertext_len != MLKEM1024_CIPHERTEXT || shared_len != MLKEM_SHARED) return 0;
  EVP_PKEY *key = EVP_PKEY_kem_new_raw_public_key(NID_MLKEM1024, public_key, public_len);
  EVP_PKEY_CTX *ctx = key == NULL ? NULL : EVP_PKEY_CTX_new(key, NULL);
  int ok = ctx != NULL && EVP_PKEY_encapsulate(ctx, ciphertext, &ciphertext_len, shared, &shared_len) &&
           ciphertext_len == MLKEM1024_CIPHERTEXT && shared_len == MLKEM_SHARED;
  EVP_PKEY_CTX_free(ctx);
  EVP_PKEY_free(key);
  return answer(ok);
}

int32_t itc_mlkem1024_decapsulate(const uint8_t *secret, size_t secret_len, const uint8_t *ciphertext,
                                  size_t ciphertext_len, uint8_t *shared, size_t shared_len) {
  if (secret_len != MLKEM1024_SECRET || ciphertext_len != MLKEM1024_CIPHERTEXT || shared_len != MLKEM_SHARED) return 0;
  EVP_PKEY *key = EVP_PKEY_kem_new_raw_secret_key(NID_MLKEM1024, secret, secret_len);
  EVP_PKEY_CTX *ctx = key == NULL ? NULL : EVP_PKEY_CTX_new(key, NULL);
  int ok = ctx != NULL && EVP_PKEY_decapsulate(ctx, shared, &shared_len, ciphertext, ciphertext_len) &&
           shared_len == MLKEM_SHARED;
  EVP_PKEY_CTX_free(ctx);
  EVP_PKEY_free(key);
  return answer(ok);
}

// For AES-GCM the context holds the key schedule inline and EVP_AEAD_CTX_cleanup leaves it as it is, so both callers
// wipe the context themselves.
static int gcm(EVP_AEAD_CTX *ctx, const uint8_t *key, size_t key_len, size_t nonce_len) {
  return key_len == GCM_KEY && nonce_len == GCM_NONCE &&
         EVP_AEAD_CTX_init(ctx, EVP_aead_aes_256_gcm(), key, key_len, GCM_TAG, NULL);
}

int32_t itc_aes256gcm_seal(const uint8_t *key, size_t key_len, const uint8_t *nonce, size_t nonce_len,
                           const uint8_t *aad, size_t aad_len, const uint8_t *plain, size_t plain_len, uint8_t *out,
                           size_t out_len) {
  EVP_AEAD_CTX ctx;
  EVP_AEAD_CTX_zero(&ctx);
  size_t wrote = 0;
  int ok = out_len >= GCM_TAG && out_len - GCM_TAG == plain_len && gcm(&ctx, key, key_len, nonce_len) &&
           EVP_AEAD_CTX_seal(&ctx, out, &wrote, out_len, nonce, nonce_len, plain, plain_len, aad, aad_len) &&
           wrote == out_len;
  EVP_AEAD_CTX_cleanup(&ctx);
  OPENSSL_cleanse(&ctx, sizeof ctx);
  return answer(ok);
}

int32_t itc_aes256gcm_open(const uint8_t *key, size_t key_len, const uint8_t *nonce, size_t nonce_len,
                           const uint8_t *aad, size_t aad_len, const uint8_t *sealed, size_t sealed_len, uint8_t *out,
                           size_t out_len) {
  if (sealed_len < GCM_TAG || out_len != sealed_len - GCM_TAG) return 0;
  EVP_AEAD_CTX ctx;
  EVP_AEAD_CTX_zero(&ctx);
  size_t wrote = 0;
  int ok = gcm(&ctx, key, key_len, nonce_len) &&
           EVP_AEAD_CTX_open(&ctx, out, &wrote, out_len, nonce, nonce_len, sealed, sealed_len, aad, aad_len) &&
           wrote == out_len;
  EVP_AEAD_CTX_cleanup(&ctx);
  OPENSSL_cleanse(&ctx, sizeof ctx);
  return answer(ok);
}

int32_t itc_ed25519_public(const uint8_t *secret, size_t secret_len, uint8_t *public_key, size_t public_len) {
  uint8_t pair[ED25519_PRIVATE_KEY_LEN];
  if (secret_len != ED25519_SEED_LEN || public_len != ED25519_PUBLIC_KEY_LEN) return 0;
  ED25519_keypair_from_seed(public_key, pair, secret);
  OPENSSL_cleanse(pair, sizeof pair);
  return 1;
}

int32_t itc_ed25519_sign(const uint8_t *secret, size_t secret_len, const uint8_t *message, size_t message_len,
                         uint8_t *signature, size_t signature_len) {
  uint8_t pair[ED25519_PRIVATE_KEY_LEN], public_key[ED25519_PUBLIC_KEY_LEN];
  if (secret_len != ED25519_SEED_LEN || signature_len != ED25519_SIGNATURE_LEN) return 0;
  ED25519_keypair_from_seed(public_key, pair, secret);
  int ok = ED25519_sign(signature, message, message_len, pair);
  OPENSSL_cleanse(pair, sizeof pair);
  return answer(ok);
}

int32_t itc_ed25519_verify(const uint8_t *public_key, size_t public_len, const uint8_t *message, size_t message_len,
                           const uint8_t *signature, size_t signature_len) {
  if (public_len != ED25519_PUBLIC_KEY_LEN || signature_len != ED25519_SIGNATURE_LEN) return 0;
  return answer(ED25519_verify(message, message_len, signature, public_key));
}

int32_t itc_p256_verify(const uint8_t *x, size_t x_len, const uint8_t *y, size_t y_len, const uint8_t *message,
                        size_t message_len, const uint8_t *signature, size_t signature_len) {
  if (x_len != 32 || y_len != 32 || signature_len != 64) return 0;
  uint8_t digest[SHA256_DIGEST_LENGTH];
  SHA256(message, message_len, digest);
  EC_KEY *key = EC_KEY_new_by_curve_name(NID_X9_62_prime256v1);
  BIGNUM *at_x = BN_bin2bn(x, x_len, NULL), *at_y = BN_bin2bn(y, y_len, NULL);
  BIGNUM *r = BN_bin2bn(signature, 32, NULL), *s = BN_bin2bn(signature + 32, 32, NULL);
  ECDSA_SIG *both = ECDSA_SIG_new();
  int ok = key != NULL && at_x != NULL && at_y != NULL && r != NULL && s != NULL && both != NULL;
  // From here on the signature owns its two numbers.
  if (ok && ECDSA_SIG_set0(both, r, s)) r = s = NULL;
  else ok = 0;
  ok = ok && EC_KEY_set_public_key_affine_coordinates(key, at_x, at_y) && ECDSA_do_verify(digest, sizeof digest, both, key) == 1;
  ECDSA_SIG_free(both);
  BN_free(r);
  BN_free(s);
  BN_free(at_x);
  BN_free(at_y);
  EC_KEY_free(key);
  return answer(ok);
}

int32_t itc_mldsa87_verify(const uint8_t *public_key, size_t public_len, const uint8_t *message, size_t message_len,
                           const uint8_t *signature, size_t signature_len) {
  if (public_len != MLDSA87_PUBLIC || signature_len != MLDSA87_SIGNATURE) return 0;
  EVP_PKEY *key = EVP_PKEY_pqdsa_new_raw_public_key(NID_MLDSA87, public_key, public_len);
  EVP_MD_CTX ctx;
  EVP_MD_CTX_init(&ctx);
  int ok = key != NULL && EVP_DigestVerifyInit(&ctx, NULL, NULL, NULL, key) &&
           EVP_DigestVerify(&ctx, signature, signature_len, message, message_len);
  EVP_MD_CTX_cleanup(&ctx);
  EVP_PKEY_free(key);
  return answer(ok);
}
