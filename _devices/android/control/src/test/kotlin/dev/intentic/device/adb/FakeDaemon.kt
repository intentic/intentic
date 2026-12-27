package dev.intentic.device.adb

import org.bouncycastle.asn1.ASN1Integer
import org.bouncycastle.asn1.DERBitString
import org.bouncycastle.asn1.DERNull
import org.bouncycastle.asn1.DERSequence
import org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.AlgorithmIdentifier
import org.bouncycastle.asn1.x509.SubjectPublicKeyInfo
import org.bouncycastle.asn1.x509.Time
import org.bouncycastle.asn1.x509.V3TBSCertificateGenerator
import org.bouncycastle.crypto.util.PrivateKeyFactory
import org.bouncycastle.tls.AlertDescription
import org.bouncycastle.tls.Certificate
import org.bouncycastle.tls.CertificateEntry
import org.bouncycastle.tls.CertificateRequest
import org.bouncycastle.tls.CipherSuite
import org.bouncycastle.tls.DefaultTlsServer
import org.bouncycastle.tls.ProtocolVersion
import org.bouncycastle.tls.SignatureScheme
import org.bouncycastle.tls.TlsCredentials
import org.bouncycastle.tls.TlsFatalAlert
import org.bouncycastle.tls.TlsServerProtocol
import org.bouncycastle.tls.crypto.TlsCryptoParameters
import org.bouncycastle.tls.crypto.impl.bc.BcDefaultTlsCredentialedSigner
import org.bouncycastle.tls.crypto.impl.bc.BcTlsCrypto
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import java.security.spec.MGF1ParameterSpec
import java.security.spec.PSSParameterSpec
import java.util.Date
import java.util.Vector
import kotlin.concurrent.thread

/** A key in memory, where the phone's is in its Keystore. */
class SoftIdentity(private val pair: KeyPair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()) : AdbIdentity {
    override val publicKey = pair.public as RSAPublicKey
    val privateKey: ByteArray get() = pair.private.encoded

    override val certificate: ByteArray = run {
        val algorithm = AlgorithmIdentifier(PKCSObjectIdentifiers.sha256WithRSAEncryption, DERNull.INSTANCE)
        val name = X500Name("CN=Intentic")
        val body = V3TBSCertificateGenerator().apply {
            setSerialNumber(ASN1Integer(1))
            setSignature(algorithm)
            setIssuer(name)
            setSubject(name)
            setStartDate(Time(Date(0)))
            setEndDate(Time(Date(4_102_444_800_000)))
            setSubjectPublicKeyInfo(SubjectPublicKeyInfo.getInstance(pair.public.encoded))
        }.generateTBSCertificate()
        val signed = Signature.getInstance("SHA256withRSA").apply { initSign(pair.private); update(body.encoded) }.sign()
        DERSequence(arrayOf(body, algorithm, DERBitString(signed))).encoded
    }

    override fun signature(): Signature =
        Signature.getInstance("RSASSA-PSS").apply {
            setParameter(PSSParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, 32, 1))
            initSign(pair.private)
        }
}

/**
 * The phone's debugging daemon as far as this app meets it, written from adbd's own sources: a pairing port that takes
 * [code], and a connection port that lets in whoever shows [known]'s key and answers each service with what [answer] says.
 */
internal class FakeDaemon(private val known: AdbIdentity, private val code: String = "123456", private val answer: (service: String, body: ByteArray) -> ByteArray = { _, _ -> ByteArray(0) }) : Closeable {
    private val pairing = listen { input, output ->
        val tls = Tls(input, output, known = null)
        val spake = Spake2(Spake2.Role.SERVER, code.toByteArray() + tls.keyMaterial)
        val from = DataInputStream(tls.input)
        val to = DataOutputStream(tls.output)
        AdbPairing.write(to, 0, spake.message)
        val cipher = PairingCipher(spake.key(AdbPairing.read(from, 0)))
        // A wrong code ends here, before a word of our own: what the app sealed does not open.
        val said = cipher.open(AdbPairing.read(from, 1))
        paired = String(said, 1, said.drop(1).indexOf(0))
        AdbPairing.write(to, 1, cipher.seal(AdbPairing.peerInfo(1, GUID)))
        from.read()
    }
    private val connecting = listen(::connect)
    val pairingPort: Int get() = pairing.localPort
    val port: Int get() = connecting.localPort

    /** The line the app's key takes in the phone's list, once it paired. */
    @Volatile
    var paired: String? = null
        private set

    private fun listen(talk: (InputStream, OutputStream) -> Unit): ServerSocket {
        val server = ServerSocket(0, 1, InetAddress.getLoopbackAddress())
        thread(isDaemon = true) {
            while (!server.isClosed) {
                // Whatever goes wrong with one caller, the daemon hangs up on it and takes the next.
                runCatching { server.accept().use { talk(it.getInputStream(), it.getOutputStream()) } }
            }
        }
        return server
    }

    private fun connect(input: InputStream, output: OutputStream) {
        expect(input, CONNECT)
        send(output, STARTTLS, 0x01000000, 0)
        expect(input, STARTTLS)
        val tls = Tls(input, output, known)
        send(tls.output, CONNECT, 0x01000001, PIECE, "device::ro.product.name=test".toByteArray())
        while (true) {
            val open = expect(tls.input, OPEN)
            val service = String(open.payload).trimEnd('\u0000')
            if (service.startsWith("refused:")) {
                send(tls.output, CLOSE, 0, open.arg0)
                continue
            }
            // A service that takes a file is told so in its own name, as `package install -S <size>` is.
            val size = Regex("-S (\\d+)").find(service)?.groupValues?.get(1)?.toInt() ?: 0
            val body = ByteArrayOutputStream()
            send(tls.output, OKAY, REMOTE, open.arg0)
            while (body.size() < size) {
                val piece = expect(tls.input, WRITE).payload
                check(piece.size <= PIECE) { "${piece.size} bytes in one piece" }
                body.write(piece)
                send(tls.output, OKAY, REMOTE, open.arg0)
            }
            for (piece in answer(service, body.toByteArray()).toList().chunked(PIECE)) {
                send(tls.output, WRITE, REMOTE, open.arg0, piece.toByteArray())
                expect(tls.input, OKAY)
            }
            send(tls.output, CLOSE, REMOTE, open.arg0)
            expect(tls.input, CLOSE)
        }
    }

    private class Message(val arg0: Int, val payload: ByteArray)

    private fun expect(input: InputStream, command: Int): Message {
        val header = ByteBuffer.wrap(ByteArray(24).also { DataInputStream(input).readFully(it) }).order(ByteOrder.LITTLE_ENDIAN)
        check(header.getInt(0) == command && header.getInt(20) == command.inv()) { "not the message that comes next" }
        val payload = ByteArray(header.getInt(12)).also { DataInputStream(input).readFully(it) }
        check(header.getInt(16) == payload.sumOf { it.toInt() and 0xff }) { "a wrong sum" }
        return Message(header.getInt(4), payload)
    }

    private fun send(output: OutputStream, command: Int, arg0: Int, arg1: Int, payload: ByteArray = ByteArray(0)) {
        output.write(
            ByteBuffer.allocate(24 + payload.size).order(ByteOrder.LITTLE_ENDIAN).putInt(command).putInt(arg0).putInt(arg1).putInt(payload.size)
                .putInt(payload.sumOf { it.toInt() and 0xff }).putInt(command.inv()).put(payload).array(),
        )
        output.flush()
    }

    override fun close() {
        pairing.close()
        connecting.close()
    }

    /** The daemon's end of TLS 1.3, which asks the app for its certificate. With [known], any other key is turned away. */
    private class Tls(input: InputStream, output: OutputStream, private val known: AdbIdentity?) {
        private val own = SoftIdentity()
        private lateinit var exported: ByteArray
        private val protocol = TlsServerProtocol(input, output).also { it.accept(Server()) }
        val input: InputStream = protocol.inputStream
        val output: OutputStream = protocol.outputStream
        val keyMaterial: ByteArray get() = exported

        private inner class Server : DefaultTlsServer(BcTlsCrypto(SecureRandom())) {
            private val bc = crypto as BcTlsCrypto

            override fun getSupportedVersions(): Array<ProtocolVersion> = ProtocolVersion.TLSv13.only()

            override fun getSupportedCipherSuites(): IntArray = intArrayOf(CipherSuite.TLS_AES_128_GCM_SHA256)

            override fun getCredentials(): TlsCredentials {
                val shown = Certificate(ByteArray(0), arrayOf(CertificateEntry(bc.createCertificate(own.certificate), null)))
                val scheme = SignatureScheme.getSignatureAndHashAlgorithm(SignatureScheme.rsa_pss_rsae_sha256)
                return BcDefaultTlsCredentialedSigner(TlsCryptoParameters(context), bc, PrivateKeyFactory.createKey(own.privateKey), shown, scheme)
            }

            override fun getCertificateRequest(): CertificateRequest =
                CertificateRequest(ByteArray(0), Vector(listOf(SignatureScheme.getSignatureAndHashAlgorithm(SignatureScheme.rsa_pss_rsae_sha256))), null, null)

            override fun notifyClientCertificate(shown: Certificate) {
                if (shown.isEmpty || (known != null && !shown.getCertificateAt(0).encoded.contentEquals(known.certificate))) {
                    throw TlsFatalAlert(AlertDescription.certificate_unknown)
                }
            }

            override fun notifyHandshakeComplete() {
                super.notifyHandshakeComplete()
                exported = context.exportKeyingMaterial("adb-label\u0000", null, 64)
            }
        }
    }

    companion object {
        const val GUID = "adb-TEST-abc123"
        private const val CONNECT = 0x4e584e43
        private const val STARTTLS = 0x534c5453
        private const val OPEN = 0x4e45504f
        private const val OKAY = 0x59414b4f
        private const val WRITE = 0x45545257
        private const val CLOSE = 0x45534c43
        private const val REMOTE = 77
        private const val PIECE = 4096
    }
}
