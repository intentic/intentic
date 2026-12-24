#include <string.h>

#include <openssl/aead.h>
#include <openssl/aes.h>
#include <openssl/digest.h>
#include <openssl/err.h>
#include <openssl/hmac.h>
#include <openssl/mem.h>
#include <openssl/sha.h>

#include "srtp.h"

enum { GCM_NONCE = 12, GCM_TAG = 16 };

static uint64_t handle(void *pointer) {
  if (pointer == NULL) ERR_clear_error();
  return (uint64_t)(uintptr_t)pointer;
}

static int32_t answer(int ok) {
  if (!ok) ERR_clear_error();
  return ok ? 1 : 0;
}

uint64_t itc_gcm_new(const uint8_t *key, size_t key_len) {
  if (key_len != 16 && key_len != 32) return 0;
  const EVP_AEAD *aead = key_len == 16 ? EVP_aead_aes_128_gcm() : EVP_aead_aes_256_gcm();
  return handle(EVP_AEAD_CTX_new(aead, key, key_len, GCM_TAG));
}

void itc_gcm_free(uint64_t gcm) { EVP_AEAD_CTX_free((EVP_AEAD_CTX *)(uintptr_t)gcm); }

int32_t itc_gcm_seal(uint64_t gcm, const uint8_t *nonce, size_t nonce_len, const uint8_t *aad, size_t aad_len,
                     uint8_t *buffer, size_t buffer_len) {
  if (gcm == 0 || nonce_len != GCM_NONCE || buffer_len < GCM_TAG) return 0;
  size_t wrote = 0;
  return answer(EVP_AEAD_CTX_seal((const EVP_AEAD_CTX *)(uintptr_t)gcm, buffer, &wrote, buffer_len, nonce, nonce_len, buffer,
                                  buffer_len - GCM_TAG, aad, aad_len) &&
                wrote == buffer_len);
}

int32_t itc_gcm_open(uint64_t gcm, const uint8_t *nonce, size_t nonce_len, const uint8_t *aad, size_t aad_len,
                     uint8_t *buffer, size_t buffer_len) {
  if (gcm == 0 || nonce_len != GCM_NONCE || buffer_len < GCM_TAG) return 0;
  size_t wrote = 0;
  return answer(EVP_AEAD_CTX_open((const EVP_AEAD_CTX *)(uintptr_t)gcm, buffer, &wrote, buffer_len, nonce, nonce_len, buffer,
                                  buffer_len, aad, aad_len) &&
                wrote == buffer_len - GCM_TAG);
}

uint64_t itc_ctr_new(const uint8_t *key, size_t key_len) {
  AES_KEY *schedule = key_len == 16 || key_len == 32 ? OPENSSL_malloc(sizeof *schedule) : NULL;
  if (schedule != NULL && AES_set_encrypt_key(key, (unsigned)key_len * 8, schedule) != 0) {
    OPENSSL_free(schedule);
    schedule = NULL;
  }
  return handle(schedule);
}

// OPENSSL_free wipes what it frees.
void itc_ctr_free(uint64_t ctr) { OPENSSL_free((void *)(uintptr_t)ctr); }

int32_t itc_ctr_apply(uint64_t ctr, const uint8_t *counter, size_t counter_len, uint8_t *buffer, size_t buffer_len) {
  uint8_t block[AES_BLOCK_SIZE], stream[AES_BLOCK_SIZE] = {0};
  unsigned used = 0;
  if (ctr == 0 || counter_len != sizeof block) return 0;
  memcpy(block, counter, sizeof block);
  if (buffer_len != 0)
    AES_ctr128_encrypt(buffer, buffer, buffer_len, (const AES_KEY *)(uintptr_t)ctr, block, stream, &used);
  OPENSSL_cleanse(stream, sizeof stream);
  return 1;
}

uint64_t itc_hmac_sha1_new(const uint8_t *key, size_t key_len) {
  HMAC_CTX *hmac = HMAC_CTX_new();
  // AWS-LC takes no key as "the key it already has", and an empty one is a key too.
  if (hmac != NULL && !HMAC_Init_ex(hmac, key_len == 0 ? (const uint8_t *)"" : key, key_len, EVP_sha1(), NULL)) {
    HMAC_CTX_free(hmac);
    hmac = NULL;
  }
  return handle(hmac);
}

void itc_hmac_sha1_free(uint64_t hmac) { HMAC_CTX_free((HMAC_CTX *)(uintptr_t)hmac); }

int32_t itc_hmac_sha1_of(uint64_t hmac, const uint8_t *head, size_t head_len, const uint8_t *tail, size_t tail_len,
                         uint8_t *out, size_t out_len) {
  HMAC_CTX *ctx = (HMAC_CTX *)(uintptr_t)hmac;
  unsigned wrote = 0;
  if (ctx == NULL || out_len != SHA_DIGEST_LENGTH) return 0;
  return answer(HMAC_Init_ex(ctx, NULL, 0, NULL, NULL) && HMAC_Update(ctx, head, head_len) &&
                HMAC_Update(ctx, tail, tail_len) && HMAC_Final(ctx, out, &wrote) && wrote == SHA_DIGEST_LENGTH);
}
