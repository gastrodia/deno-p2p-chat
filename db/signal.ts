// WebRTC 信令邮箱:offer / answer / ice 经 Deno KV 中转
// 利用 KV 全局强一致 + 跨 isolate watch,解决单例 Map 分裂、isolate 回收丢状态等问题。
import { DenoKV } from "./denoKV.ts"
import { SignalMessage } from "@/message/types.ts"

// 信令 60s 内未消费即自动过期,无需手动清理
const SIGNAL_TTL = 60_000

export class SignalDB {
  private kv: Deno.Kv
  private static instance: SignalDB | null = null

  private constructor(kv: Deno.Kv) {
    this.kv = kv
  }

  // 投递一条信令到目标用户的邮箱,并 bump 指针触发其 watch
  // 注意:每条信令用独立 key(带时间戳+id),避免 watch 合并丢失连续的 ICE
  async post(sig: SignalMessage) {
    const ts = Date.now()
    await this.kv.atomic()
      .set(["signal", sig.to, ts, sig.id], sig, { expireIn: SIGNAL_TTL })
      .set(["sigptr", sig.to], ts, { expireIn: SIGNAL_TTL })
      .commit()
  }

  // 排空目标用户邮箱:列出所有待处理信令并删除,返回供推送
  async drain(to: string, from?: string): Promise<SignalMessage[]> {
    const out: SignalMessage[] = []
    const entries = this.kv.list<SignalMessage>({ prefix: ["signal", to] })
    for await (const entry of entries) {
      if (from && entry.value.from !== from) continue
      out.push(entry.value)
      await this.kv.delete(entry.key)
    }
    return out
  }

  // 监听指针变化(跨 isolate)。每次有新信令投递,指针变动即触发。
  watch(to: string): ReadableStream<unknown[]> {
    return this.kv.watch([["sigptr", to]])
  }

  static async create(): Promise<SignalDB> {
    if (SignalDB.instance) {
      return SignalDB.instance
    }
    const kv = await DenoKV.create()
    SignalDB.instance = new SignalDB(kv)
    return SignalDB.instance
  }
}
