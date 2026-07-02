// WebRTC 端到端连接管理:一个 PeerManager 维护与某个对端的 RTCPeerConnection + DataChannel。
// 信令经 /api/signal(出站 POST)与 WsProvider 喂入的 onSignal(入站,来自 SSE)中转。
// 采用 Perfect Negotiation 模式自动处理双方同时发起(glare)冲突。
import { IceCandidateInit, SignalKind, SignalMessage } from "@/message/types.ts"
import { Message } from "@/message/types.ts"
import uuid from "@/utils/uuid.ts"

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  // NAT 穿透兜底时再加 TURN:{ urls, username, credential }
]

type PeerEvent = "message" | "state"
interface PeerHandlers {
  message: (m: Message) => void
  state: (open: boolean) => void
}

export class PeerManager {
  private pc!: RTCPeerConnection
  private dc?: RTCDataChannel
  private polite: boolean
  private makingOffer = false
  private ignoreOffer = false
  private closed = false
  // 是否曾建立过 DataChannel:用于识别「对端重启」与决定是否需要重建
  private established = false
  // 远端描述就绪前缓冲的 ICE 候选(否则 addIceCandidate 会抛 remoteDescription null)
  private pendingCandidates: IceCandidateInit[] = []
  // 串行化入站信令处理:onSignal 是 async,SSE 会连续推送,必须排队避免乱序
  private opChain: Promise<void> = Promise.resolve()
  private resetTimer?: ReturnType<typeof setTimeout>
  private signalTimer?: ReturnType<typeof setInterval>
  private pollingSignals = false

  private listeners: { [K in PeerEvent]: Array<PeerHandlers[K]> } = {
    message: [],
    state: [],
  }

  constructor(private me: string, private peer: string) {
    // 约定:id 较小者为礼让方(polite),冲突时回滚;较大者主动创建 DataChannel 发起连接
    this.polite = me < peer
    this.build()
    this.startSignalPolling()
    // 通知对端「我(重新)上线了」:若对端尚握着旧连接,会据此丢弃并重新协商
    this.postSignal("bye", {})
  }

  // 构建一个全新的 RTCPeerConnection(首次连接与重建自愈共用)
  private build() {
    this.makingOffer = false
    this.ignoreOffer = false
    this.pendingCandidates = []
    this.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    this.setup()
    if (!this.polite) {
      this.bindChannel(this.pc.createDataChannel("chat"))
    }
  }

  // 丢弃当前 pc 并重建(对端刷新/连接失败后的自愈)。旧 pc 的回调由 pc 句柄守卫忽略。
  private rebuild() {
    if (this.closed) return
    this.established = false
    try {
      this.dc?.close()
    } catch (_e) { /* ignore */ }
    try {
      this.pc.close()
    } catch (_e) { /* ignore */ }
    this.dc = undefined
    this.build()
    this.startSignalPolling()
    this.postSignal("bye", {})
  }

  // 延迟重建:connectionState 进入失败态时兜底自愈(bye 信令是更快的主路径)
  private scheduleReset() {
    if (this.closed) return
    clearTimeout(this.resetTimer)
    this.resetTimer = setTimeout(() => {
      if (this.closed) return
      const s = this.pc.connectionState
      if (s === "failed" || s === "closed" || s === "disconnected") {
        this.rebuild()
      }
    }, 1500)
  }

  // ── 事件订阅(供 ChatRoom 使用,风格对齐 WsEmitter)──
  on<K extends PeerEvent>(key: K, cb: PeerHandlers[K]) {
    this.listeners[key].push(cb)
  }
  off<K extends PeerEvent>(key: K, cb: PeerHandlers[K]) {
    const arr = this.listeners[key]
    const i = arr.indexOf(cb)
    if (i !== -1) arr.splice(i, 1)
  }
  private emit<K extends PeerEvent>(
    key: K,
    ...args: Parameters<PeerHandlers[K]>
  ) {
    for (const cb of this.listeners[key]) {
      // @ts-ignore 参数类型已由 PeerHandlers 约束
      cb(...args)
    }
  }

  // 经 DataChannel 直发消息。返回 false 表示通道未就绪(调用方应回退到 WS 服务器中转)
  send(m: Message): boolean {
    if (this.dc?.readyState === "open") {
      this.dc.send(JSON.stringify(m))
      return true
    }
    return false
  }

  isOpen() {
    return this.dc?.readyState === "open"
  }

  close() {
    this.closed = true
    clearTimeout(this.resetTimer)
    this.stopSignalPolling()
    this.dc?.close()
    this.pc.close()
    this.listeners.message = []
    this.listeners.state = []
  }

  // ── 处理入站信令(由 WsProvider 从 SSE 收到后调用)──
  // 串行化:把每条信令链到上一条之后,避免并发执行导致 ICE 早于 offer 被处理。
  onSignal(sig: SignalMessage) {
    this.opChain = this.opChain
      .then(() => this.handleSignal(sig))
      .catch((e) => console.error("onSignal error:", e))
    return this.opChain
  }

  private async handleSignal(sig: SignalMessage) {
    if (this.closed) return

    // 对端(重)上线:仅当本端已建立过连接才需要丢弃旧 pc 重新协商;
    // 首次握手阶段(尚未 established)忽略,避免无谓重建打断正在进行的协商。
    if (sig.kind === "bye") {
      if (this.established || this.pc.connectionState === "connected") {
        this.rebuild()
      }
      return
    }

    if (sig.kind === "offer" || sig.kind === "answer") {
      // 已建立过连接却又收到全新 offer ⇒ 对端是新实例,先重建再以应答方处理
      if (sig.kind === "offer" && this.established) {
        this.rebuild()
      }
      const desc: RTCSessionDescriptionInit = { type: sig.kind, sdp: sig.sdp }
      const offerCollision = sig.kind === "offer" &&
        (this.makingOffer || this.pc.signalingState !== "stable")
      this.ignoreOffer = !this.polite && offerCollision
      if (this.ignoreOffer) return // 非礼让方忽略冲突的 offer

      await this.pc.setRemoteDescription(desc) // 礼让方此处会自动回滚
      await this.flushCandidates() // 远端描述就绪,补投缓冲的 ICE
      if (sig.kind === "offer") {
        await this.pc.setLocalDescription()
        this.postSignal("answer", { sdp: this.pc.localDescription!.sdp })
      }
    } else if (sig.kind === "ice" && sig.candidate) {
      // 远端描述未就绪时先缓冲,否则 addIceCandidate 会抛错丢弃候选
      if (!this.pc.remoteDescription) {
        this.pendingCandidates.push(sig.candidate)
        return
      }
      try {
        await this.pc.addIceCandidate(sig.candidate)
      } catch (e) {
        if (!this.ignoreOffer) throw e // 被忽略的 offer 对应的 ICE 失败可吞掉
      }
    }
  }

  private async flushCandidates() {
    const cands = this.pendingCandidates
    this.pendingCandidates = []
    for (const c of cands) {
      try {
        await this.pc.addIceCandidate(c)
      } catch (e) {
        console.error("addIceCandidate(flush) failed:", e)
      }
    }
  }

  private setup() {
    // 捕获当前 pc:重建后旧 pc 的回调据此被忽略,避免干扰新连接
    const pc = this.pc

    // 本地 ICE candidate → 发给对方
    pc.onicecandidate = ({ candidate }) => {
      if (pc !== this.pc) return
      if (candidate) this.postSignal("ice", { candidate: candidate.toJSON() })
    }

    // 需要协商(创建 channel 会触发)→ 生成 offer
    pc.onnegotiationneeded = async () => {
      if (pc !== this.pc) return
      try {
        this.makingOffer = true
        await pc.setLocalDescription() // 现代无参写法,自动 createOffer
        if (pc !== this.pc) return
        this.postSignal("offer", { sdp: pc.localDescription!.sdp })
      } catch (e) {
        console.error("negotiation error:", e)
      } finally {
        this.makingOffer = false
      }
    }

    // 礼让方:被动接收对方创建的 DataChannel
    pc.ondatachannel = (e) => {
      if (pc !== this.pc) return
      this.bindChannel(e.channel)
    }

    pc.onconnectionstatechange = () => {
      if (pc !== this.pc) return
      const s = pc.connectionState
      if (s === "failed" || s === "disconnected" || s === "closed") {
        this.emit("state", false)
        this.scheduleReset() // 兜底自愈
      }
    }
  }

  private bindChannel(dc: RTCDataChannel) {
    this.dc = dc
    dc.onopen = () => {
      this.established = true
      this.stopSignalPolling()
      this.emit("state", true)
    }
    dc.onclose = () => {
      this.emit("state", false)
      this.startSignalPolling()
    }
    dc.onmessage = (e) => {
      try {
        this.emit("message", JSON.parse(e.data) as Message)
      } catch (err) {
        console.error("bad DC message:", err)
      }
    }
  }

  // 出站信令 → POST /api/signal(服务端会盖 from)
  private postSignal(kind: SignalKind, body: Partial<SignalMessage>) {
    fetch("/api/signal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: uuid(),
        to: this.peer,
        kind,
        ...body,
      }),
    }).catch((e) => console.error("postSignal failed:", e))
  }

  private startSignalPolling() {
    if (this.closed || this.signalTimer) return
    const tick = () =>
      this.pollSignals().catch((e) => {
        console.error("poll signals failed:", e)
      })
    tick()
    this.signalTimer = setInterval(tick, 1_500)
  }

  private stopSignalPolling() {
    if (this.signalTimer) clearInterval(this.signalTimer)
    this.signalTimer = undefined
  }

  private async pollSignals() {
    if (this.closed || this.pollingSignals || this.isOpen()) return
    this.pollingSignals = true
    try {
      const res = await fetch(
        `/api/signal?peer=${encodeURIComponent(this.peer)}`,
      )
      if (!res.ok) return
      const { messages } = await res.json() as { messages: SignalMessage[] }
      for (const sig of messages) {
        if (sig.from === this.peer) await this.onSignal(sig)
      }
    } finally {
      this.pollingSignals = false
    }
  }
}
