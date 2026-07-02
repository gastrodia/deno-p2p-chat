import { DenoKV } from "./denoKV.ts"

const OFFLINE_MESSAGE_TTL = 30 * 24 * 60 * 60_000

export interface EncryptedOfflineMessage {
  id: string
  from: string
  to: string
  encryptedKey: string
  iv: string
  ciphertext: string
  createdAt: number
}

export class OfflineMessageDB {
  private static instance: OfflineMessageDB | null = null

  constructor(private kv: Deno.Kv) {}

  async enqueue(message: EncryptedOfflineMessage) {
    await this.kv.set(
      ["offline", message.to, message.createdAt, message.id],
      message,
      { expireIn: OFFLINE_MESSAGE_TTL },
    )
  }

  async drain(
    userId: string,
    from?: string,
  ): Promise<EncryptedOfflineMessage[]> {
    const out: EncryptedOfflineMessage[] = []
    const entries = this.kv.list<EncryptedOfflineMessage>({
      prefix: ["offline", userId],
    })
    for await (const entry of entries) {
      if (from && entry.value.from !== from) continue
      out.push(entry.value)
      await this.kv.delete(entry.key)
    }
    return out
  }

  static async create(): Promise<OfflineMessageDB> {
    if (OfflineMessageDB.instance) return OfflineMessageDB.instance
    const kv = await DenoKV.create()
    OfflineMessageDB.instance = new OfflineMessageDB(kv)
    return OfflineMessageDB.instance
  }
}
