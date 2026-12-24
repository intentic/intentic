#include <stdio.h>
#include <string.h>

#include <openssl/bio.h>
#include <openssl/ec.h>
#include <openssl/ec_key.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/mem.h>
#include <openssl/nid.h>
#include <openssl/pem.h>
#include <openssl/rand.h>
#include <openssl/rsa.h>
#include <openssl/x509v3.h>

#include "shim.h"

static int32_t answer(int ok) {
  if (!ok) ERR_clear_error();
  return ok ? 1 : 0;
}

static BIO *over(const uint8_t *text, size_t len) {
  return len > INT32_MAX ? NULL : BIO_new_mem_buf(text, (ossl_ssize_t)len);
}

int32_t itc_pem_first(const uint8_t *pem, size_t pem_len, const uint8_t *label, size_t label_len, uint8_t *out,
                      size_t out_len, uint64_t *wrote) {
  BIO *in = over(pem, pem_len);
  int found = 0, ok = 0;
  while (in != NULL && !found) {
    char *name = NULL, *header = NULL;
    uint8_t *data = NULL;
    long len = 0;
    if (!PEM_read_bio(in, &name, &header, &data, &len)) break;
    found = strlen(name) == label_len && memcmp(name, label, label_len) == 0;
    ok = found && (size_t)len <= out_len;
    if (ok) {
      memcpy(out, data, (size_t)len);
      *wrote = (uint64_t)len;
    }
    // What a PEM block holds may be a key.
    OPENSSL_cleanse(data, (size_t)len);
    OPENSSL_free(name);
    OPENSSL_free(header);
    OPENSSL_free(data);
  }
  BIO_free(in);
  return answer(ok);
}

int32_t itc_certificate_dates(const uint8_t *der, size_t der_len, int64_t *from, int64_t *until) {
  if (der_len > INT32_MAX) return 0;
  const uint8_t *at = der;
  X509 *cert = d2i_X509(NULL, &at, (long)der_len);
  int ok = cert != NULL && at == der + der_len && ASN1_TIME_to_posix(X509_get0_notBefore(cert), from) &&
           ASN1_TIME_to_posix(X509_get0_notAfter(cert), until);
  X509_free(cert);
  return answer(ok);
}

enum { FLAW_NONE, FLAW_SHORT_KEY, FLAW_SHA1, FLAW_FOR_CLIENTS };

static EVP_PKEY *new_key(int32_t kind, int32_t flaw) {
  static const int ids[] = {EVP_PKEY_EC, EVP_PKEY_ED25519, EVP_PKEY_RSA};
  if (flaw == FLAW_SHORT_KEY) kind = 2;
  if (kind < 0 || kind > 2) return NULL;
  EVP_PKEY *key = NULL;
  EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_id(ids[kind], NULL);
  int ok = ctx != NULL && EVP_PKEY_keygen_init(ctx) &&
           (kind != 0 || EVP_PKEY_CTX_set_ec_paramgen_curve_nid(ctx, NID_X9_62_prime256v1)) &&
           (kind != 2 || EVP_PKEY_CTX_set_rsa_keygen_bits(ctx, flaw == FLAW_SHORT_KEY ? 1024 : 2048)) && EVP_PKEY_keygen(ctx, &key);
  EVP_PKEY_CTX_free(ctx);
  return ok ? key : NULL;
}

static int extend(X509 *cert, int nid, const char *value) {
  X509_EXTENSION *extension = X509V3_EXT_nconf_nid(NULL, NULL, nid, value);
  int ok = extension != NULL && X509_add_ext(cert, extension, -1);
  X509_EXTENSION_free(extension);
  return ok;
}

static int add_name(GENERAL_NAMES *list, const uint8_t *name, size_t len) {
  char text[256];
  memcpy(text, name, len);
  text[len] = 0;
  GENERAL_NAME *entry = GENERAL_NAME_new();
  if (entry == NULL) return 0;
  ASN1_OCTET_STRING *ip = a2i_IPADDRESS(text);
  ASN1_IA5STRING *dns = ip == NULL ? ASN1_IA5STRING_new() : NULL;
  if (ip != NULL) {
    GENERAL_NAME_set0_value(entry, GEN_IPADD, ip);
  } else if (dns != NULL && ASN1_STRING_set(dns, name, (ossl_ssize_t)len)) {
    GENERAL_NAME_set0_value(entry, GEN_DNS, dns);
  } else {
    ASN1_IA5STRING_free(dns);
    GENERAL_NAME_free(entry);
    return 0;
  }
  if (sk_GENERAL_NAME_push(list, entry)) return 1;
  GENERAL_NAME_free(entry);
  return 0;
}

static int add_names(X509 *cert, const uint8_t *names, size_t names_len) {
  GENERAL_NAMES *list = GENERAL_NAMES_new();
  int ok = list != NULL;
  for (size_t at = 0; ok && at < names_len; at += 1 + names[at])
    ok = names[at] != 0 && names[at] < names_len - at && add_name(list, names + at + 1, names[at]);
  if (ok && names_len != 0) ok = X509_add1_ext_i2d(cert, NID_subject_alt_name, list, 0, X509V3_ADD_DEFAULT);
  GENERAL_NAMES_free(list);
  return ok;
}

static int describe(X509 *cert, EVP_PKEY *key, const uint8_t *names, size_t names_len, int64_t from, int64_t until,
                    int32_t authority, int32_t flaw, int signs_itself) {
  uint8_t serial[16];
  X509_NAME *subject = X509_get_subject_name(cert);
  // rcgen's name for a certificate nobody named. In a chain each needs its own, since a chain is followed by them.
  char common[64] = "rcgen self signed cert";
  BIGNUM *number = BN_new();
  int ok = number != NULL && RAND_bytes(serial, sizeof serial);
  serial[0] &= 0x7f;
  if (authority || !signs_itself)
    snprintf(common, sizeof common, "test %s %02x%02x%02x%02x", authority ? "authority" : "certificate", serial[0],
             serial[1], serial[2], serial[3]);
  ok = ok && BN_bin2bn(serial, sizeof serial, number) && BN_to_ASN1_INTEGER(number, X509_get_serialNumber(cert)) &&
       X509_set_version(cert, X509_VERSION_3) &&
       X509_NAME_add_entry_by_txt(subject, "CN", MBSTRING_UTF8, (const uint8_t *)common, -1, -1, 0) &&
       ASN1_TIME_set_posix(X509_getm_notBefore(cert), from) && ASN1_TIME_set_posix(X509_getm_notAfter(cert), until) &&
       X509_set_pubkey(cert, key) && add_names(cert, names, names_len) &&
       (!authority || extend(cert, NID_basic_constraints, "critical,CA:TRUE")) &&
       (flaw != FLAW_FOR_CLIENTS || extend(cert, NID_ext_key_usage, "clientAuth"));
  BN_free(number);
  return ok;
}

static int give(BIO *from, uint8_t *out, size_t out_len, uint64_t *wrote) {
  const uint8_t *text = NULL;
  size_t len = 0;
  if (!BIO_mem_contents(from, &text, &len) || len > out_len) return 0;
  memcpy(out, text, len);
  *wrote = len;
  return 1;
}

int32_t itc_certificate_issue(const uint8_t *names, size_t names_len, int64_t from, int64_t until, int32_t kind,
                              int32_t authority, int32_t flaw, const uint8_t *issuer, size_t issuer_len,
                              const uint8_t *issuer_key, size_t issuer_key_len, uint8_t *certificate, size_t certificate_len,
                              uint64_t *certificate_wrote, uint8_t *key, size_t key_len, uint64_t *key_wrote) {
  BIO *issuer_in = issuer_len == 0 ? NULL : over(issuer, issuer_len);
  BIO *issuer_key_in = issuer_key_len == 0 ? NULL : over(issuer_key, issuer_key_len);
  BIO *cert_out = BIO_new(BIO_s_mem()), *key_out = BIO_new(BIO_s_mem());
  X509 *parent = issuer_in == NULL ? NULL : PEM_read_bio_X509(issuer_in, NULL, NULL, NULL);
  EVP_PKEY *parent_key = issuer_key_in == NULL ? NULL : PEM_read_bio_PrivateKey(issuer_key_in, NULL, NULL, NULL);
  EVP_PKEY *own = new_key(kind, flaw);
  X509 *cert = X509_new();
  EVP_PKEY *signer = issuer_len == 0 ? own : parent_key;
  int ok = cert != NULL && own != NULL && signer != NULL && cert_out != NULL && key_out != NULL &&
           (issuer_len == 0 || parent != NULL) &&
           describe(cert, own, names, names_len, from, until, authority, flaw, issuer_len == 0) &&
           X509_set_issuer_name(cert, X509_get_subject_name(parent == NULL ? cert : parent)) &&
           X509_sign(cert, signer,
                     EVP_PKEY_id(signer) == EVP_PKEY_ED25519 ? NULL : flaw == FLAW_SHA1 ? EVP_sha1() : EVP_sha256()) &&
           PEM_write_bio_X509(cert_out, cert) &&
           PEM_write_bio_PKCS8PrivateKey(key_out, own, NULL, NULL, 0, NULL, NULL) &&
           give(cert_out, certificate, certificate_len, certificate_wrote) &&
           give(key_out, key, key_len, key_wrote);
  X509_free(cert);
  X509_free(parent);
  EVP_PKEY_free(own);
  EVP_PKEY_free(parent_key);
  BIO_free(issuer_in);
  BIO_free(issuer_key_in);
  BIO_free(cert_out);
  BIO_free(key_out);
  return answer(ok);
}
