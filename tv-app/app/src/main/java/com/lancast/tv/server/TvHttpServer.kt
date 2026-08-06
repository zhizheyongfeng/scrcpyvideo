package com.lancast.tv.server

import android.content.Context
import fi.iki.elonen.NanoHTTPD
import fi.iki.elonen.NanoWSD
import java.io.ByteArrayInputStream

/**
 * HTTPS server on the TV: serves the control page from app assets, exposes the
 * cert for download, and upgrades connections to WebSockets (NanoWSD handles
 * the upgrade automatically and routes ordinary requests to serveHttp).
 */
class TvHttpServer(
    private val context: Context,
    private val cert: CertManager.Result,
    private val hub: SignalHub,
    port: Int,
) : NanoWSD(port) {

    override fun openWebSocket(handshake: NanoHTTPD.IHTTPSession): NanoWSD.WebSocket =
        LancastSocket(hub, handshake)

    override fun serveHttp(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
        val uri = session.uri ?: "/"
        if (uri == "/cert.cer") {
            return NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.OK,
                "application/x-x509-ca-cert",
                ByteArrayInputStream(cert.derCert),
                cert.derCert.size.toLong(),
            )
        }
        val path = uri.removePrefix("/").ifEmpty { "index.html" }
        if (path.contains("..") || path.contains(':')) {
            return NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.NOT_FOUND,
                "text/plain",
                "Not found",
            )
        }
        return try {
            val stream = context.assets.open("www/$path")
            val bytes = stream.readBytes()
            stream.close()
            NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.OK,
                mimeType(path),
                ByteArrayInputStream(bytes),
                bytes.size.toLong(),
            )
        } catch (e: Exception) {
            NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.NOT_FOUND,
                "text/plain",
                "Not found",
            )
        }
    }

    private fun mimeType(path: String): String = when {
        path.endsWith(".html") -> "text/html; charset=utf-8"
        path.endsWith(".js") -> "text/javascript; charset=utf-8"
        path.endsWith(".css") -> "text/css; charset=utf-8"
        path.endsWith(".svg") -> "image/svg+xml"
        path.endsWith(".png") -> "image/png"
        else -> "application/octet-stream"
    }
}
