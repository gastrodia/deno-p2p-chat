import { EventMap } from "./types.ts"
class WsEmitter<T extends Record<string, { type: string }>> {
  private listeners: { [K in keyof T]?: Array<(data: T[K]) => void> } = {}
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
