import { EventMap } from "./types.ts"
class WsEmitter<T extends Record<string, { type: string }>> {
  private listeners: { [K in keyof T]?: Array<(data: T[K]) => void> } = {}
  // 快照类事件:缓存最新值,对晚于消息到达才注册的监听器补发(BehaviorSubject 语义)。
  // 服务端在 socket 打开时即推送 SESSIONS,而 Session/ChatRoom 的监听器要等
  // setValue 重渲染后才挂上,否则首条快照会被静默丢弃(列表看不到对方)。
  private stickyKeys = new Set<string>(["SESSIONS", "ON_OFF", "ONLINE"])
  private lastSticky: { [K in keyof T]?: T[K] } = {}
  private ws!: WebSocket
  private url: string
  private pingTimer?: ReturnType<typeof setTimeout>
  private onPing: (ws: WsEmitter<T>) => void
  // 新 Deploy 空闲超时最低可达 5s,心跳需压到其下避免实例被回收
  private pingDelay = 4000

  // 自动重连
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private reconnectDelay = 1000
  private readonly minReconnectDelay = 1000
  private readonly maxReconnectDelay = 30000
  private closedByUser = false

  constructor(url: string, onPing: (ws: WsEmitter<T>) => void) {
    this.url = url
    this.onPing = onPing
    this.connect()
    // 页面切回前台时,若连接已断则立刻重连
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibility)
    }
  }

  private connect() {
    this.ws = new WebSocket(this.url)
    this.ws.onopen = this.wsOnOpen.bind(this)
    this.ws.onmessage = this.wsOnMessage.bind(this)
    this.ws.onclose = this.wsOnClose.bind(this)
  }

  private onVisibility = () => {
    if (
      document.visibilityState === "visible" &&
      this.ws.readyState !== WebSocket.OPEN &&
      this.ws.readyState !== WebSocket.CONNECTING
    ) {
      this.scheduleReconnect(0)
    }
  }

  private wsOnOpen() {
    // 连接成功,重置退避
    this.reconnectDelay = this.minReconnectDelay
  }

  private scheduleReconnect(delay = this.reconnectDelay) {
    if (this.closedByUser) return
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => this.connect(), delay)
    // 指数退避,封顶 maxReconnectDelay
    this.reconnectDelay = Math.min(
      this.reconnectDelay * 2,
      this.maxReconnectDelay,
    )
  }

  private wsOnClose() {
    clearTimeout(this.pingTimer)
    console.log("WebSocket connection closed")
    this.scheduleReconnect()
  }

  // 主动关闭,停止重连
  close() {
    this.closedByUser = true
    clearTimeout(this.pingTimer)
    clearTimeout(this.reconnectTimer)
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibility)
    }
    this.ws.close()
  }

  private wsOnMessage(event: MessageEvent) {
    try {
      const data = JSON.parse(event.data) as T[keyof T]
      const type = data.type as keyof T
      this.ping()
      // 快照事件缓存最新值,供晚注册的监听器补发(无论当前是否有监听器)
      if (this.stickyKeys.has(type as string)) {
        this.lastSticky[type] = data as T[typeof type]
      }
      if (this.listeners[type]) {
        this.emit(type, data as T[typeof type])
      }
    } catch (error) {
      console.error("Error processing message:", error)
    }
  }

  private ping() {
    clearTimeout(this.pingTimer)
    this.pingTimer = setTimeout(() => {
      this.onPing(this)
    }, this.pingDelay)
  }

  send(data: T[keyof T]) {
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ping()
      this.ws.send(JSON.stringify(data))
    }
  }

  on<K extends keyof T>(key: K, callback: (data: T[K]) => void) {
    if (!this.listeners[key]) {
      this.listeners[key] = []
    }
    this.listeners[key]!.push(callback)
    // 该快照事件若已有缓存(消息早于监听器到达),立即补发最新值
    const sticky = this.lastSticky[key]
    if (sticky !== undefined) {
      callback(sticky)
    }
  }

  off<K extends keyof T>(key: K, callback: (data: T[K]) => void) {
    const callbacks = this.listeners[key]
    if (callbacks) {
      const index = callbacks.indexOf(callback)
      if (index !== -1) {
        callbacks.splice(index, 1)
      }
    }
  }

  private emit<K extends keyof T>(key: K, data: T[K]) {
    const callbacks = this.listeners[key]
    if (callbacks) {
      for (const cb of callbacks) {
        cb(data)
      }
    }
  }
}
export function createWs(
  url: string,
  onPing: (ws: WsEmitter<EventMap>) => void,
) {
  return new WsEmitter<EventMap>(url, onPing)
}

export type WsMessage = ReturnType<typeof createWs>
