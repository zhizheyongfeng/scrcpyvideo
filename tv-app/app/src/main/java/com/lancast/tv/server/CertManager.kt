package com.lancast.tv.server

import android.content.Context
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.Extension
import org.bouncycastle.asn1.x509.GeneralName
import org.bouncycastle.asn1.x509.GeneralNames
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder
import fi.iki.elonen.NanoHTTPD
import java.io.File
import java.math.BigInteger
import java.net.NetworkInterface
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.util.Date
import javax.net.ssl.SSLServerSocketFactory

/**
 * Generates a self-signed server certificate with SAN = the TV's current LAN IP
 * and persists it as a PKCS12 keystore. Regenerates if the IP changes so the
 * "install this cert once per IP" flow on the PC keeps working.
 */
object CertManager {
    private const val KS_PASSWORD = "lancast2026"
    private const val ALIAS = "lancast"
    private const val VALIDITY_MS = 10L * 365 * 24 * 3600 * 1000

    data class Result(
        val sslFactory: SSLServerSocketFactory,
        val lanIp: String,
        val derCert: ByteArray,
    )

    fun ensure(context: Context): Result {
        val ip = findLanIpv4() ?: "127.0.0.1"
        val dir = File(context.filesDir, "certs").apply { mkdirs() }
        val storeFile = File(dir, "lancast.p12")
        if (!storeFile.exists() || !certMatchesIp(storeFile, ip)) {
            generateKeystore(storeFile, ip)
        }
        val ks = load(storeFile)
        val kmf = javax.net.ssl.KeyManagerFactory.getInstance(
            javax.net.ssl.KeyManagerFactory.getDefaultAlgorithm(),
        )
        kmf.init(ks, KS_PASSWORD.toCharArray())
        val ssl = NanoHTTPD.makeSSLSocketFactory(ks, kmf)
        val cert = ks.getCertificate(ALIAS) as X509Certificate
        return Result(ssl, ip, cert.encoded)
    }

    private fun load(file: File): KeyStore {
        val ks = KeyStore.getInstance("PKCS12")
        file.inputStream().use { ks.load(it, KS_PASSWORD.toCharArray()) }
        return ks
    }

    private fun certMatchesIp(file: File, ip: String): Boolean = try {
        val cert = load(file).getCertificate(ALIAS) as? X509Certificate ?: return false
        val sans = cert.subjectAlternativeNames ?: return false
        sans.any { it.size >= 2 && it[0] == 7 && it[1] == ip } // 7 = IP address
    } catch (e: Exception) {
        false
    }

    private fun generateKeystore(file: File, ip: String) {
        val kp = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        val now = Date()
        val expiry = Date(now.time + VALIDITY_MS)
        val name = X500Name("CN=LANCast, O=LANCast")
        val san = GeneralNames(GeneralName(GeneralName.iPAddress, ip))
        val builder = JcaX509v3CertificateBuilder(
            name, BigInteger.valueOf(now.time), now, expiry, name, kp.public,
        )
        builder.addExtension(Extension.subjectAlternativeName, false, san)
        val signer = JcaContentSignerBuilder("SHA256withRSA").build(kp.private)
        val cert = JcaX509CertificateConverter().getCertificate(builder.build(signer))
        cert.checkValidity()

        val ks = KeyStore.getInstance("PKCS12")
        ks.load(null, null)
        ks.setKeyEntry(ALIAS, kp.private, KS_PASSWORD.toCharArray(), arrayOf(cert))
        file.outputStream().use { ks.store(it, KS_PASSWORD.toCharArray()) }
    }

    fun findLanIpv4(): String? {
        var fallback: String? = null
        NetworkInterface.getNetworkInterfaces()?.toList()?.forEach { nif ->
            if (!nif.isUp || nif.isLoopback) return@forEach
            nif.inetAddresses?.toList()?.forEach { addr ->
                val s = addr.hostAddress ?: return@forEach
                if (addr.isSiteLocalAddress) return s
                if (fallback == null) fallback = s
            }
        }
        return fallback
    }
}
