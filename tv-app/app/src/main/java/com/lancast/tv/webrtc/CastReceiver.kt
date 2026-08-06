package com.lancast.tv.webrtc

import android.os.Handler
import android.os.Looper
import android.view.View
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceViewRenderer
import org.webrtc.VideoTrack

/**
 * Answers one WebRTC offer per owner cycle and renders the incoming video track
 * to the full-screen SurfaceViewRenderer. A new offer from a different client
 * replaces the previous PeerConnection.
 */
class CastReceiver(
    private val factory: PeerConnectionFactory,
    private val renderer: SurfaceViewRenderer,
) {
    private var pc: PeerConnection? = null
    private var peerId: String? = null
    private var onOutgoing: ((JSONObject) -> Unit)? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    @Synchronized
    fun handleSignal(from: String, sdp: JSONObject?, ice: JSONObject?, outgoing: (JSONObject) -> Unit) {
        if (sdp != null && sdp.optString("type") == "offer") {
            startPeer(from, outgoing, sdp)
        } else if (ice != null && peerId == from) {
            pc?.addIceCandidate(
                IceCandidate(
                    ice.optString("candidate"),
                    ice.optInt("sdpMLineIndex"),
                    ice.optString("sdpMid"),
                ),
            )
        }
    }

    private fun startPeer(from: String, outgoing: (JSONObject) -> Unit, offerSdp: JSONObject) {
        closePeer()
        peerId = from
        onOutgoing = outgoing

        val config = PeerConnection.RTCConfiguration(emptyList<PeerConnection.IceServer>())
        val observer = object : PeerConnection.Observer {
            override fun onAddTrack(receiver: RtpReceiver, streams: Array<MediaStream>) {
                val track = receiver.track()
                if (track is VideoTrack) {
                    mainHandler.post {
                        renderer.visibility = View.VISIBLE
                        track.addSink(renderer)
                    }
                }
            }

            override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
                mainHandler.post {
                    when (newState) {
                        PeerConnection.PeerConnectionState.CONNECTED -> renderer.visibility = View.VISIBLE
                        PeerConnection.PeerConnectionState.DISCONNECTED,
                        PeerConnection.PeerConnectionState.FAILED,
                        PeerConnection.PeerConnectionState.CLOSED,
                        -> renderer.visibility = View.GONE
                        else -> {}
                    }
                }
            }

            override fun onIceCandidate(candidate: IceCandidate) {
                val iceJson = JSONObject()
                    .put("candidate", candidate.sdp)
                    .put("sdpMLineIndex", candidate.sdpMLineIndex)
                    .put("sdpMid", candidate.sdpMid)
                onOutgoing?.invoke(JSONObject().put("ice", iceJson))
            }

            override fun onSignalingChange(newState: PeerConnection.SignalingState) {}
            override fun onIceConnectionChange(newState: PeerConnection.IceConnectionState) {}
            override fun onIceConnectionReceivingChange(receiving: Boolean) {}
            override fun onIceGatheringChange(newState: PeerConnection.IceGatheringState) {}
            override fun onIceCandidatesRemoved(candidates: Array<IceCandidate>) {}
            override fun onAddStream(stream: MediaStream) {}
            override fun onRemoveStream(stream: MediaStream) {}
            override fun onDataChannel(dataChannel: DataChannel) {}
            override fun onRenegotiationNeeded() {}
        }

        val newPc = factory.createPeerConnection(config, observer) ?: return
        pc = newPc

        newPc.setRemoteDescription(
            object : SdpObserver {
                override fun onCreateSuccess(sdp: SessionDescription?) {}
                override fun onCreateFailure(error: String?) {}
                override fun onSetSuccess() = createAnswerAndSend(newPc)
                override fun onSetFailure(error: String?) {}
            },
            SessionDescription(SessionDescription.Type.OFFER, offerSdp.getString("sdp")),
        )
    }

    private fun createAnswerAndSend(pc: PeerConnection) {
        val constraints = MediaConstraints()
        constraints.mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveVideo", "true"))
        pc.createAnswer(
            object : SdpObserver {
                override fun onCreateSuccess(answer: SessionDescription?) {
                    pc.setLocalDescription(
                        object : SdpObserver {
                            override fun onCreateSuccess(sdp: SessionDescription?) {}
                            override fun onCreateFailure(error: String?) {}
                            override fun onSetSuccess() {
                                val sdpJson = JSONObject()
                                    .put("type", answer?.type?.canonicalForm() ?: "answer")
                                    .put("sdp", answer?.description ?: "")
                                onOutgoing?.invoke(JSONObject().put("sdp", sdpJson))
                            }
                            override fun onSetFailure(error: String?) {}
                        },
                        answer,
                    )
                }
                override fun onCreateFailure(error: String?) {}
                override fun onSetSuccess() {}
                override fun onSetFailure(error: String?) {}
            },
            constraints,
        )
    }

    @Synchronized
    private fun closePeer() {
        pc?.close()
        pc = null
        peerId = null
        onOutgoing = null
        mainHandler.post { renderer.visibility = View.GONE }
    }

    @Synchronized
    fun close() = closePeer()
}
