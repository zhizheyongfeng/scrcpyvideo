package com.lancast.tv.webrtc

import android.content.Context
import org.webrtc.EglBase
import org.webrtc.PeerConnectionFactory

object WebRtc {
    lateinit var factory: PeerConnectionFactory
        private set

    lateinit var sharedEglContext: EglBase.Context
        private set

    private lateinit var rootEglBase: EglBase

    fun init(context: Context) {
        if (::factory.isInitialized) return
        val options = PeerConnectionFactory.InitializationOptions.builder(context)
            .setEnableInternalTracer(false)
            .createInitializationOptions()
        PeerConnectionFactory.initialize(options)
        factory = PeerConnectionFactory.builder().createPeerConnectionFactory()
        rootEglBase = EglBase.create()
        sharedEglContext = rootEglBase.eglBaseContext
    }
}
