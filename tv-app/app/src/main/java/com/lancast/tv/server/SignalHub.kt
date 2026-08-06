package com.lancast.tv.server

import android.os.Handler
import android.os.Looper
import com.lancast.tv.webrtc.CastReceiver
import org.json.JSONArray
import org.json.JSONObject
import fi.iki.elonen.NanoWSD
import java.util.concurrent.ConcurrentHashMap

/**
 * Authoritative takeover-queue state machine (mirror of dev-server/server.js).
 *
 * Messages in (from PC clients):
 *   request_cast, cancel_request, accept_all, reject_all, stop_cast,
 *   cast_started, webrtc{sdp|ice}
 * Messages out: welcome, queue_update, granted, grant_expired, timeout,
 *   rejected, dethroned, webrtc{sdp|ice}
 */
class SignalHub(
    private val cast: CastReceiver,
    private val ui: UiCallbacks,
) {
    interface UiCallbacks {
        fun onStateChanged(owner: OwnerInfo?, queue: List<QueueEntry>, casting: Boolean)
    }

    data class OwnerInfo(val clientId: String, val nickname: String)
    data class QueueEntry(val clientId: String, val nickname: String, val ts: Long)

    private val clients = ConcurrentHashMap<String, NanoWSD.WebSocket>()
    private val nicknames = ConcurrentHashMap<String, String>()
    private var seq = 0

    private var owner: OwnerInfo? = null
    private val queue = ArrayDeque<QueueEntry>()
    private var pendingGrant: String? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var timeoutTask: Runnable? = null
    private var grantTask: Runnable? = null

    fun issueClientId() = "c${++seq}"

    @Synchronized
    fun register(clientId: String, nickname: String, ws: NanoWSD.WebSocket) {
        clients[clientId] = ws
        nicknames[clientId] = nickname
        sendTo(clientId, JSONObject().put("type", "welcome")
            .put("clientId", clientId)
            .put("role", "client")
            .put("state", stateJson()))
        broadcastQueue()
    }

    @Synchronized
    fun unregister(clientId: String) {
        val wasOwner = owner?.clientId == clientId
        val wasPending = pendingGrant == clientId
        clients.remove(clientId)
        nicknames.remove(clientId)
        queue.removeAll { it.clientId == clientId }
        if (queue.isEmpty()) cancelTimeout()
        if (wasOwner) {
            owner = null
            cancelTimeout()
            broadcastQueue()
            grantNext()
        } else if (wasPending) {
            pendingGrant = null
            cancelGrant()
            broadcastQueue()
            grantNext()
        } else {
            broadcastQueue()
        }
    }

    @Synchronized
    fun onMessage(clientId: String, json: JSONObject) {
        when (json.optString("type")) {
            "request_cast" -> {
                if (owner?.clientId == clientId || pendingGrant == clientId) return
                if (queue.any { it.clientId == clientId }) return
                queue.addLast(QueueEntry(clientId, nicknames[clientId] ?: "PC", System.currentTimeMillis()))
                if (owner == null) {
                    cancelTimeout()
                    grantNext()
                } else if (timeoutTask == null) {
                    scheduleTimeout()
                }
                broadcastQueue()
            }

            "cancel_request" -> {
                queue.removeAll { it.clientId == clientId }
                if (queue.isEmpty()) cancelTimeout()
                broadcastQueue()
            }

            "accept_all" -> {
                cancelTimeout()
                if (queue.isNotEmpty()) grantNext() else broadcastQueue()
            }

            "reject_all" -> {
                cancelTimeout()
                val queued = queue.toList()
                queue.clear()
                queued.forEach { if (clients.containsKey(it.clientId)) sendTo(it.clientId, msg("rejected")) }
                broadcastQueue()
            }

            "give_up" -> {
                if (pendingGrant != clientId) return
                pendingGrant = null
                cancelGrant()
                grantNext()
            }

            "stop_cast" -> {
                if (owner?.clientId == clientId) {
                    owner = null
                    cancelTimeout()
                    broadcastQueue()
                    grantNext()
                }
            }

            "cast_started" -> {
                if (pendingGrant != clientId) return
                cancelGrant()
                val old = owner
                owner = OwnerInfo(clientId, nicknames[clientId] ?: "PC")
                pendingGrant = null
                if (old != null && clients.containsKey(old.clientId)) {
                    sendTo(old.clientId, msg("dethroned"))
                }
                broadcastQueue()
                ui.onStateChanged(owner, queue.toList(), true)
            }

            "webrtc" -> {
                val active = pendingGrant ?: owner?.clientId
                if (active != clientId) return
                val sdp = json.optJSONObject("sdp")
                val ice = json.optJSONObject("ice")
                cast.handleSignal(clientId, sdp, ice) { payload ->
                    val out = JSONObject().put("type", "webrtc").put("from", "receiver")
                    val it = payload.keys()
                    while (it.hasNext()) {
                        val k = it.next()
                        out.put(k, payload.get(k))
                    }
                    sendTo(clientId, out)
                }
            }
        }
    }

    // ------------------------------------------------------------- internals
    @Synchronized
    private fun grantNext() {
        while (queue.isNotEmpty()) {
            val req = queue.removeFirst()
            if (!clients.containsKey(req.clientId)) continue
            pendingGrant = req.clientId
            sendTo(req.clientId, msg("granted"))
            cancelGrant()
            val id = req.clientId
            grantTask = Runnable { onGrantTimeout(id) }
            mainHandler.postDelayed(grantTask!!, GRANT_TIMEOUT_MS)
            broadcastQueue() // surface pendingGrant so every client sees the granting state
            return
        }
        pendingGrant = null
        broadcastQueue()
    }

    @Synchronized
    private fun onGrantTimeout(clientId: String) {
        if (pendingGrant != clientId) return
        pendingGrant = null
        grantTask = null
        if (clients.containsKey(clientId)) sendTo(clientId, msg("grant_expired"))
        grantNext()
    }

    @Synchronized
    private fun onRequestTimeout() {
        timeoutTask = null
        val queued = queue.toList()
        queue.clear()
        queued.forEach { if (clients.containsKey(it.clientId)) sendTo(it.clientId, msg("timeout")) }
        broadcastQueue()
    }

    private fun scheduleTimeout() {
        timeoutTask = Runnable { onRequestTimeout() }
        mainHandler.postDelayed(timeoutTask!!, REQUEST_TIMEOUT_MS)
    }

    private fun cancelTimeout() {
        timeoutTask?.let { mainHandler.removeCallbacks(it) }
        timeoutTask = null
    }

    private fun cancelGrant() {
        grantTask?.let { mainHandler.removeCallbacks(it) }
        grantTask = null
    }

    @Synchronized
    private fun broadcastQueue() {
        clients.keys.forEach { sendTo(it, JSONObject().put("type", "queue_update").put("state", stateJson())) }
        ui.onStateChanged(owner, queue.toList(), owner != null || pendingGrant != null)
    }

    private fun stateJson() = JSONObject()
        .put("owner", owner?.let { JSONObject().put("clientId", it.clientId).put("nickname", it.nickname) }
            ?: JSONObject.NULL)
        .put("queue", JSONArray().apply {
            queue.forEach { put(JSONObject().put("clientId", it.clientId).put("nickname", it.nickname).put("ts", it.ts)) }
        })
        .put("pendingGrant", pendingGrant ?: JSONObject.NULL)

    private fun msg(type: String) = JSONObject().put("type", type)

    private fun sendTo(clientId: String, json: JSONObject) {
        clients[clientId]?.send(json.toString())
    }

    companion object {
        private const val REQUEST_TIMEOUT_MS = 60_000L
        private const val GRANT_TIMEOUT_MS = 10_000L
    }
}
