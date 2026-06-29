/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// WebRTC 端到端连接管理:一个 PeerManager 维护与某个对端的 RTCPeerConnection + DataChannel。
// 信令经 /api/signal(出站 POST)与 WsProvider 喂入的 onSignal(入站,来自 SSE)中转。
// 采用 Perfect Negotiation 模式自动处理双方同时发起(glare)冲突。
import { SignalKind, SignalMessage } from "@/message/types.ts"
import { Message } from "@/message/types.ts"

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
  private pc: RTCPeerConnection
  private dc?: RTCDataChannel
  private polite: boolean
  private makingOffer = false
  private ignoreOffer = false
  private closed = false

  private listeners: { [K in PeerEvent]: Array<PeerHandlers[K]> } = {
    message: [],
    state: [],
  }

  constructor(private me: string, private peer: string) {
    // 约定:id 较小者为礼让方(polite),冲突时回滚;较大者主动创建 DataChannel 发起连接
    this.polite = me < peer
    this.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    this.setup()
    if (!this.polite) {
      this.bindChannel(this.pc.createDataChannel("chat"))
    }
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
    this.dc?.close()
    this.pc.close()
    this.listeners.message = []
    this.listeners.state = []
  }

  // ── 处理入站信令(由 WsProvider 从 SSE 收到后调用)──
  async onSignal(sig: SignalMessage) {
    if (this.closed) return
    try {
      if (sig.kind === "offer" || sig.kind === "answer") {
        const desc: RTCSessionDescriptionInit = { type: sig.kind, sdp: sig.sdp }
        const offerCollision = sig.kind === "offer" &&
          (this.makingOffer || this.pc.signalingState !== "stable")
        this.ignoreOffer = !this.polite && offerCollision
        if (this.ignoreOffer) return // 非礼让方忽略冲突的 offer

        await this.pc.setRemoteDescription(desc) // 礼让方此处会自动回滚
        if (sig.kind === "offer") {
          await this.pc.setLocalDescription()
          this.postSignal("answer", { sdp: this.pc.localDescription!.sdp })
        }
      } else if (sig.kind === "ice" && sig.candidate) {
        try {
          await this.pc.addIceCandidate(sig.candidate)
        } catch (e) {
          if (!this.ignoreOffer) throw e // 被忽略的 offer 对应的 ICE 失败可吞掉
        }
      }
    } catch (e) {
      console.error("onSignal error:", e)
    }
  }

  private setup() {
    // 本地 ICE candidate → 发给对方
    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.postSignal("ice", { candidate: candidate.toJSON() })
    }

    // 需要协商(创建 channel 会触发)→ 生成 offer
    this.pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true
        await this.pc.setLocalDescription() // 现代无参写法,自动 createOffer
        this.postSignal("offer", { sdp: this.pc.localDescription!.sdp })
      } catch (e) {
        console.error("negotiation error:", e)
      } finally {
        this.makingOffer = false
      }
    }

    // 礼让方:被动接收对方创建的 DataChannel
    this.pc.ondatachannel = (e) => this.bindChannel(e.channel)

    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState
      if (s === "failed" || s === "disconnected" || s === "closed") {
        this.emit("state", false)
      }
    }
  }

  private bindChannel(dc: RTCDataChannel) {
    this.dc = dc
    dc.onopen = () => this.emit("state", true)
    dc.onclose = () => this.emit("state", false)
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
        id: crypto.randomUUID(),
        to: this.peer,
        kind,
        ...body,
      }),
    }).catch((e) => console.error("postSignal failed:", e))
  }
}
