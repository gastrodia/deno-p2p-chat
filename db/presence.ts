// 跨 isolate 在线状态注册表 + WS 投递邮箱。
// 新版 Deno Deploy 是多 isolate serverless,各 WebSocket 落在不同实例,进程内 Map
// 互不可见 → 在线列表脑裂。改用 Deno KV 存全局在线态,用 kv.watch 做跨实例投递。
import { DenoKV } from "./denoKV.ts"
import { SafeUser } from "@/db/user.ts"
import { EventMapKey } from "@/message/types.ts"

// 在线记录存活窗口:靠心跳续期;超时未续即视为离线(覆盖异常断连/实例崩溃)
const PRESENCE_TTL = 15_000
// 投递邮箱里未被消费的消息存活窗口
const BOX_TTL = 30_000

export interface PresenceRecord {
  user: SafeUser
  chatWith?: string // 当前正在和谁聊(用于 ON_OFF 路由与已读判断)
  updatedAt: number
}

// 跨 isolate 投递的 WS 事件信封
export interface WsEnvelope {
  type: EventMapKey
  data: unknown
}

export class PresenceDB {
  private kv: Deno.Kv
  private static instance: PresenceDB | null = null

  private constructor(kv: Deno.Kv) {
    this.kv = kv
  }

  // ── 在线注册表 ──

  // 上线 / 切换聊天对象:写记录并 bump 指针,触发各 isolate 重算本地用户的列表
  async setOnline(rec: PresenceRecord) {
    await this.kv.atomic()
      .set(["presence", rec.user.id], rec, { expireIn: PRESENCE_TTL })
      .set(["presence_ptr"], Date.now())
      .commit()
  }

  // 心跳续期:只刷新 TTL,不 bump 指针(否则每次心跳都会触发全员重算)
  async refresh(rec: PresenceRecord) {
    await this.kv.set(["presence", rec.user.id], rec, {
      expireIn: PRESENCE_TTL,
    })
  }

  // 下线:删记录并 bump 指针
  async setOffline(userId: string) {
    await this.kv.atomic()
      .delete(["presence", userId])
      .set(["presence_ptr"], Date.now())
      .commit()
  }

  // 仅 bump 指针:联系人列表(最后一条 / 未读)变化时,触发各 isolate 重算
  async bump() {
    await this.kv.set(["presence_ptr"], Date.now())
  }

  async get(userId: string): Promise<PresenceRecord | null> {
    return (await this.kv.get<PresenceRecord>(["presence", userId])).value
  }

  // 列出全部在线记录(已过期的不会返回)。注意 ["presence_ptr"] 是独立 key,不被此前缀命中
  async list(): Promise<PresenceRecord[]> {
    const out: PresenceRecord[] = []
    const it = this.kv.list<PresenceRecord>({ prefix: ["presence"] })
    for await (const e of it) out.push(e.value)
    return out
  }

  watchPresence(): ReadableStream<unknown[]> {
    return this.kv.watch([["presence_ptr"]])
  }

  // ── 跨 isolate 投递邮箱(把 WS 事件送到对方所在 isolate 的本地 socket)──

  async postDelivery(userId: string, env: WsEnvelope) {
    const ts = Date.now()
    const id = crypto.randomUUID()
    await this.kv.atomic()
      .set(["wsbox", userId, ts, id], env, { expireIn: BOX_TTL })
      .set(["wsptr", userId], ts, { expireIn: BOX_TTL })
      .commit()
  }

  async drainDelivery(userId: string): Promise<WsEnvelope[]> {
    const out: WsEnvelope[] = []
    const it = this.kv.list<WsEnvelope>({ prefix: ["wsbox", userId] })
    for await (const e of it) {
      out.push(e.value)
      await this.kv.delete(e.key)
    }
    return out
  }

  watchDelivery(userId: string): ReadableStream<unknown[]> {
    return this.kv.watch([["wsptr", userId]])
  }

  static async create(): Promise<PresenceDB> {
    if (PresenceDB.instance) return PresenceDB.instance
    const kv = await DenoKV.create()
    PresenceDB.instance = new PresenceDB(kv)
    return PresenceDB.instance
  }
}
