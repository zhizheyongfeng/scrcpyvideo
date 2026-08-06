// WebRTC sender: getDisplayMedia capture -> H.264 (hw accelerated) -> peer.
export class WebRtcSender {
  constructor(signaling) {
    this.signaling = signaling;
    this.pc = null;
    this.stream = null;
    this.onState = null;   // callback(connected: boolean)
    this.onError = null;   // callback(message: string)
  }

  get isStreaming() { return !!this.pc; }

  // Returns the chosen capture stream (for "停止投屏" UI visibility it's enough
  // that isStreaming flips, but callers may want to inspect resolution).
  async start() {
    this.stream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      audio: false,
    });
    if (!this.stream.getVideoTracks().length) throw new Error('未获取到视频轨道');

    this.pc = new RTCPeerConnection({ iceServers: [] });
    for (const track of this.stream.getVideoTracks()) this.pc.addTrack(track, this.stream);

    this.pc.onicecandidate = (e) => {
      if (e.candidate) this.signaling.sendWebRTC({ ice: e.candidate.toJSON() });
    };
    this.pc.onconnectionstatechange = () => {
      const st = this.pc.connectionState;
      if (this.onState) this.onState(st === 'connected');
      if (st === 'connected') this.signaling.castStarted();
      // 'disconnected' is usually a transient blip and can recover; only give
      // up the owner slot when ICE has truly failed, otherwise a dead owner
      // would block the whole takeover queue for the 60s timeout.
      if (st === 'failed') {
        this.signaling.stopCast();
        this.teardown();
      }
    };

    const offer = await this.pc.createOffer();
    await this._setH264Preference(offer);
    await this.pc.setLocalDescription(offer);
    this.signaling.sendWebRTC({ sdp: offer });
    return this.stream;
  }

  // Force H.264 if the negotiated codecs happen to prefer VP8/VP9.
  async _setH264Preference(offer) {
    const m = offer.sdp.match(/^m=video.*$/m);
    if (!m) return;
    const fmt = offer.sdp
      .match(/a=rtpmap:(\d+) H264/g)
      ?.map((x) => x.match(/^a=rtpmap:(\d+) H264/)[1])
      .sort((a, b) => b - a)[0];
    if (!fmt) return;
    const lines = offer.sdp.split('\n');
    const idx = lines.findIndex((l) => l.startsWith('m=video'));
    lines[idx] = `m=video 9 UDP/TLS/RTP/SAVPF ${fmt}`;
    offer.sdp = lines.join('\n');
  }

  async handleSignaling(msg) {
    if (!this.pc) return;
    if (msg.sdp) {
      if (msg.sdp.type === 'answer') {
        await this.pc.setRemoteDescription(msg.sdp);
      }
    } else if (msg.ice) {
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(msg.ice));
      } catch (e) { /* candidate races are harmless */ }
    }
  }

  teardown() {
    if (!this.pc) return;
    this.pc.onicecandidate = null;
    this.pc.onconnectionstatechange = null;
    try { this.pc.close(); } catch { /* ignore */ }
    this.pc = null;
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    if (this.onState) this.onState(false);
  }
}
