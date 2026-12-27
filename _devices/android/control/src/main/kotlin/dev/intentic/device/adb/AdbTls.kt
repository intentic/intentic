package dev.intentic.device.adb

import org.bouncycastle.tls.Certificate
import org.bouncycastle.tls.CertificateEntry
import org.bouncycastle.tls.CertificateRequest
import org.bouncycastle.tls.CipherSuite
import org.bouncycastle.tls.DefaultTlsClient
import org.bouncycastle.tls.ProtocolVersion
import org.bouncycastle.tls.SignatureAndHashAlgorithm
import org.bouncycastle.tls.SignatureScheme
import org.bouncycastle.tls.TlsAuthentication
import org.bouncycastle.tls.TlsClientProtocol
import org.bouncycastle.tls.TlsCredentialedSigner
import org.bouncycastle.tls.TlsCredentials
import org.bouncycastle.tls.TlsServerCertificate
import org.bouncycastle.tls.crypto.TlsStreamSigner
import org.bouncycastle.tls.crypto.impl.bc.BcTlsCrypto
import java.io.InputStream
import java.io.OutputStream
import java.security.SecureRandom

/**
 * TLS 1.3 to the phone's debugging daemon, showing [AdbIdentity]. BouncyCastle's rather than Android's: pairing needs key
 * material out of the session, which Android offers apps only from 17 on, and this works from 11.
 *
 * The daemon's own certificate is not checked, as adb does not check it: it is made up afresh and vouched for by nobody.
 * That it is the daemon is known from where it answers ([WirelessDebugging]), and in pairing from the code.
 */
internal class AdbTls(input: InputStream, output: OutputStream, identity: AdbIdentity) {
    private val client = Client(identity)
    private val protocol = TlsClientProtocol(input, output).also { it.connect(client) }

    val input: InputStream = protocol.inputStream
    val output: OutputStream = protocol.outputStream

    /** 64 bytes only the two ends of this session know, which tie the pairing code to it. */
    val keyMaterial: ByteArray get() = checkNotNull(client.keyMaterial) { "the handshake finished without its key material" }

    private class Client(private val identity: AdbIdentity) : DefaultTlsClient(BcTlsCrypto(SecureRandom())) {
        var keyMaterial: ByteArray? = null

        override fun getSupportedVersions(): Array<ProtocolVersion> = ProtocolVersion.TLSv13.only()

        override fun getSupportedCipherSuites(): IntArray =
            intArrayOf(CipherSuite.TLS_AES_128_GCM_SHA256, CipherSuite.TLS_AES_256_GCM_SHA384, CipherSuite.TLS_CHACHA20_POLY1305_SHA256)

        override fun getAuthentication(): TlsAuthentication = object : TlsAuthentication {
            override fun notifyServerCertificate(serverCertificate: TlsServerCertificate) = Unit

            override fun getClientCredentials(request: CertificateRequest): TlsCredentials = Signer(identity, certificateOf(request))
        }

        private fun certificateOf(request: CertificateRequest): Certificate {
            val entry = CertificateEntry(crypto.createCertificate(identity.certificate), null)
            return Certificate(request.certificateRequestContext, arrayOf(entry))
        }

        override fun notifyHandshakeComplete() {
            super.notifyHandshakeComplete()
            // The label's zero byte is in it, as the daemon counts it.
            keyMaterial = context.exportKeyingMaterial("adb-label\u0000", null, KEY_MATERIAL_BYTES)
        }
    }

    /** Signs with the key where it lives: a Keystore key signs a message, and never a digest somebody hands it. */
    private class Signer(private val identity: AdbIdentity, private val shown: Certificate) : TlsCredentialedSigner {
        override fun getCertificate(): Certificate = shown

        override fun getSignatureAndHashAlgorithm(): SignatureAndHashAlgorithm = SignatureScheme.getSignatureAndHashAlgorithm(SignatureScheme.rsa_pss_rsae_sha256)

        override fun generateRawSignature(hash: ByteArray): ByteArray = throw UnsupportedOperationException("signs a stream")

        override fun getStreamSigner(): TlsStreamSigner {
            val signature = identity.signature()
            return object : TlsStreamSigner {
                override fun getOutputStream(): OutputStream = object : OutputStream() {
                    override fun write(byte: Int) = signature.update(byte.toByte())

                    override fun write(bytes: ByteArray, offset: Int, length: Int) = signature.update(bytes, offset, length)
                }

                override fun getSignature(): ByteArray = signature.sign()
            }
        }
    }

    companion object {
        const val KEY_MATERIAL_BYTES = 64
    }
}
