package com.lancast.tv.server

import fi.iki.elonen.NanoHTTPD
import fi.iki.elonen.NanoWSD
import org.json.JSONObject
import java.io.IOException

/** One WebSocket connection from a PC control page, wired to the SignalHub. */
class LancastSocket(
    private val hub: SignalHub,
    handshake: NanoHTTPD.IHTTPSession,
) : NanoWSD.WebSocket(handshake) {
    private var clientId: String? = null

    override fun onOpen() {
        // identity is established by the client's hello message
    }

    override fun onMessage(frame: NanoWSD.WebSocketFrame) {
        val text = frame.textPayload ?: return
        val json = try {
            JSONObject(text)
        } catch (e: Exception) {
            return
        }
        when (json.optString("type")) {
            "hello" -> {
                if (json.optString("role", "client") == "receiver") {
                    // The TV itself is the receiver; browser "receiver" pages
                    // are a dev-only artifact and are not accepted here.
                    close(NanoWSD.WebSocketFrame.CloseCode.NormalClosure, "TV is the receiver", true)
                    return
                }
                val id = hub.issueClientId()
                clientId = id
                val nickname = json.optString("nickname", "PC").take(24)
                hub.register(id, nickname, this)
            }

            else -> clientId?.let { hub.onMessage(it, json) }
        }
    }

    override fun onClose(
        code: NanoWSD.WebSocketFrame.CloseCode?,
        reason: String?,
        initiatedByRemote: Boolean,
    ) {
        clientId?.let { hub.unregister(it) }
    }

    override fun onPong(pong: NanoWSD.WebSocketFrame?) {}

    override fun onException(e: IOException) {
        // close handling cleans up
    }
}
