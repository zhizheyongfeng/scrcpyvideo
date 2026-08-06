package com.lancast.tv

import android.app.Activity
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.widget.ImageView
import android.widget.TextView
import com.lancast.tv.server.CertManager
import com.lancast.tv.server.SignalHub
import com.lancast.tv.server.TvHttpServer
import com.lancast.tv.ui.Qr
import com.lancast.tv.webrtc.CastReceiver
import com.lancast.tv.webrtc.WebRtc
import fi.iki.elonen.NanoHTTPD
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer

class MainActivity : Activity(), SignalHub.UiCallbacks {
    private var server: TvHttpServer? = null
    private var receiver: CastReceiver? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val renderer = findViewById<SurfaceViewRenderer>(R.id.renderer)
        WebRtc.init(applicationContext)
        renderer.init(WebRtc.sharedEglContext, null)
        renderer.setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FIT)
        renderer.setEnableHardwareScaler(true)

        val cast = CastReceiver(WebRtc.factory, renderer)
        receiver = cast
        val hub = SignalHub(cast, this)

        val cert = CertManager.ensure(applicationContext)
        val port = 8443
        val httpServer = TvHttpServer(applicationContext, cert, hub, port)
        httpServer.makeSecure(cert.sslFactory, arrayOf("TLSv1.2", "TLSv1.3"))
        server = httpServer
        httpServer.start(NanoHTTPD.SOCKET_READ_TIMEOUT, true)

        val url = "https://${cert.lanIp}:$port/"
        findViewById<TextView>(R.id.urlText).text = url
        findViewById<ImageView>(R.id.qrView).setImageBitmap(Qr.encode(url, 240))
    }

    override fun onStateChanged(
        owner: SignalHub.OwnerInfo?,
        queue: List<SignalHub.QueueEntry>,
        casting: Boolean,
    ) {
        runOnUiThread {
            findViewById<View>(R.id.homeOverlay).visibility = if (casting) View.GONE else View.VISIBLE
            val renderer = findViewById<SurfaceViewRenderer>(R.id.renderer)
            val castOverlay = findViewById<View>(R.id.castOverlay)
            castOverlay.visibility = if (casting) View.VISIBLE else View.GONE
            findViewById<TextView>(R.id.castOwnerText).text =
                owner?.let { "正在投屏：${it.nickname}" } ?: "正在连接…"
            findViewById<TextView>(R.id.castQueueText).text =
                if (queue.isEmpty()) "" else "排队：${queue.joinToString { it.nickname }}"
            findViewById<TextView>(R.id.statusText).text =
                if (owner != null) "正在投屏：${owner.nickname}，排队 ${queue.size} 人" else "空闲"
        }
    }

    override fun onDestroy() {
        receiver?.close()
        server?.stop()
        super.onDestroy()
    }
}
