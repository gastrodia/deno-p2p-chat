import { DenoKV } from "./denoKV.ts"

export interface UserPublicKey {
  userId: string
  publicKey: JsonWebKey
  updatedAt: number
}

export interface EncryptedPrivateKeyBackup {
  encryptedPrivateKey: string
  salt: string
  iv: string
  kdf: "PBKDF2-SHA256"
  iterations: number
}

export interface UserKeyBundle
  extends UserPublicKey, EncryptedPrivateKeyBackup {}

export type KeyBundleInput = Pick<
  UserKeyBundle,
  | "publicKey"
  | "encryptedPrivateKey"
  | "salt"
  | "iv"
  | "kdf"
  | "iterations"
>

export class KeyDB {
  private static instance: KeyDB | null = null

  constructor(private kv: Deno.Kv) {}

  async setPublicKey(userId: string, publicKey: JsonWebKey) {
    const existing = await this.getKeyBundle(userId)
    await this.kv.set(
      ["keys", userId],
      {
        ...existing,
        userId,
        publicKey,
        updatedAt: Date.now(),
      } satisfies UserPublicKey | UserKeyBundle,
    )
  }

  async getPublicKey(userId: string): Promise<UserPublicKey | null> {
    const value = (await this.kv.get<UserKeyBundle | UserPublicKey>([
      "keys",
      userId,
    ])).value
    if (!value) return null
    return {
      userId: value.userId,
      publicKey: value.publicKey,
      updatedAt: value.updatedAt,
    }
  }

  async setKeyBundle(userId: string, bundle: KeyBundleInput) {
    await this.kv.set(
      ["keys", userId],
      {
        userId,
        ...bundle,
        updatedAt: Date.now(),
      } satisfies UserKeyBundle,
    )
  }

  async getKeyBundle(userId: string): Promise<UserKeyBundle | null> {
    return (await this.kv.get<UserKeyBundle>(["keys", userId])).value
  }

  static async create(): Promise<KeyDB> {
    if (KeyDB.instance) return KeyDB.instance
    const kv = await DenoKV.create()
    KeyDB.instance = new KeyDB(kv)
    return KeyDB.instance
  }
}
