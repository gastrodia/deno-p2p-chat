import { Message } from "@/message/types.ts"
import type { EncryptedOfflineMessage } from "@/db/offline.ts"
import type { KeyBundleInput, UserKeyBundle } from "@/db/keys.ts"

const KEY_STORAGE = "deno-p2p-chat:rsa-oaep-keypair:v1"
const KDF_ITERATIONS = 250_000
const RSA_PARAMS: RsaHashedKeyGenParams = {
  name: "RSA-OAEP",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
}
const AES_PARAMS: AesKeyGenParams = { name: "AES-GCM", length: 256 }

interface StoredKeyPair {
  publicKey: JsonWebKey
  privateKey: JsonWebKey
}

const bytesToBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

const base64ToBytes = (value: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

const getStoredKeys = (): StoredKeyPair | null => {
  const raw = localStorage.getItem(KEY_STORAGE)
  if (!raw) return null
  try {
    return JSON.parse(raw) as StoredKeyPair
  } catch (_e) {
    localStorage.removeItem(KEY_STORAGE)
    return null
  }
}

const importPublicKey = (publicKey: JsonWebKey) =>
  crypto.subtle.importKey(
    "jwk",
    publicKey,
    RSA_PARAMS,
    true,
    ["encrypt"],
  )

const importPrivateKey = (privateKey: JsonWebKey) =>
  crypto.subtle.importKey(
    "jwk",
    privateKey,
    RSA_PARAMS,
    true,
    ["decrypt"],
  )

const deriveBackupKey = async (
  password: string,
  salt: BufferSource,
  iterations: number,
) => {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  )
  return await crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations,
      hash: "SHA-256",
    },
    material,
    AES_PARAMS,
    false,
    ["encrypt", "decrypt"],
  )
}

const encryptPrivateKeyBackup = async (
  privateKey: JsonWebKey,
  password: string,
): Promise<Omit<KeyBundleInput, "publicKey">> => {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveBackupKey(password, salt, KDF_ITERATIONS)
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(JSON.stringify(privateKey)),
    ),
  )
  return {
    encryptedPrivateKey: bytesToBase64(ciphertext),
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    kdf: "PBKDF2-SHA256",
    iterations: KDF_ITERATIONS,
  }
}

const decryptPrivateKeyBackup = async (
  bundle: UserKeyBundle,
  password: string,
): Promise<JsonWebKey> => {
  const key = await deriveBackupKey(
    password,
    base64ToBytes(bundle.salt),
    bundle.iterations,
  )
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(bundle.iv) },
    key,
    base64ToBytes(bundle.encryptedPrivateKey),
  )
  return JSON.parse(new TextDecoder().decode(plaintext)) as JsonWebKey
}

const promptRecoveryPassword = (mode: "create" | "restore") => {
  const label = mode === "create"
    ? "Set a recovery password for encrypted key backup"
    : "Enter your recovery password to restore this device"
  return globalThis.prompt?.(label) || ""
}

const fetchKeyBundle = async (): Promise<UserKeyBundle | null> => {
  const res = await fetch("/api/keys")
  if (res.status === 404) return null
  if (!res.ok) throw new Error("Unable to load key backup")
  return await res.json() as UserKeyBundle
}

export async function ensureLocalKeyPair(): Promise<StoredKeyPair> {
  const stored = getStoredKeys()
  if (stored) return stored

  const backup = await fetchKeyBundle()
  if (backup) {
    const password = promptRecoveryPassword("restore")
    if (!password) {
      throw new Error("Recovery password is required to restore keys")
    }
    const privateKey = await decryptPrivateKeyBackup(backup, password)
    const keys: StoredKeyPair = {
      publicKey: backup.publicKey,
      privateKey,
    }
    localStorage.setItem(KEY_STORAGE, JSON.stringify(keys))
    return keys
  }

  const pair = await crypto.subtle.generateKey(RSA_PARAMS, true, [
    "encrypt",
    "decrypt",
  ])
  const password = promptRecoveryPassword("create")
  if (!password) {
    throw new Error("Recovery password is required to create keys")
  }
  const publicKey = await crypto.subtle.exportKey("jwk", pair.publicKey)
  const privateKey = await crypto.subtle.exportKey("jwk", pair.privateKey)
  const backupFields = await encryptPrivateKeyBackup(privateKey, password)
  const bundle: KeyBundleInput = {
    publicKey,
    ...backupFields,
  }
  await fetch("/api/keys", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(bundle),
  })
  const keys: StoredKeyPair = {
    publicKey,
    privateKey,
  }
  localStorage.setItem(KEY_STORAGE, JSON.stringify(keys))
  return keys
}

export async function publishPublicKey() {
  await ensureLocalKeyPair()
}

export async function encryptOfflineMessage(
  to: string,
  message: Message,
): Promise<
  Pick<
    EncryptedOfflineMessage,
    "to" | "encryptedKey" | "iv" | "ciphertext"
  >
> {
  const keyResponse = await fetch(`/api/keys?userId=${encodeURIComponent(to)}`)
  if (!keyResponse.ok) {
    throw new Error("Recipient has no encryption key yet")
  }
  const { publicKey } = await keyResponse.json() as { publicKey: JsonWebKey }
  const rsaKey = await importPublicKey(publicKey)
  const aesKey = await crypto.subtle.generateKey(AES_PARAMS, true, [
    "encrypt",
    "decrypt",
  ])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encoded = new TextEncoder().encode(JSON.stringify(message))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, encoded),
  )
  const rawAesKey = await crypto.subtle.exportKey("raw", aesKey)
  const encryptedKey = new Uint8Array(
    await crypto.subtle.encrypt({ name: "RSA-OAEP" }, rsaKey, rawAesKey),
  )

  return {
    to,
    encryptedKey: bytesToBase64(encryptedKey),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(ciphertext),
  }
}

export async function decryptOfflineMessage(
  encrypted: EncryptedOfflineMessage,
): Promise<Message> {
  const { privateKey } = await ensureLocalKeyPair()
  const rsaKey = await importPrivateKey(privateKey)
  const rawAesKey = await crypto.subtle.decrypt(
    { name: "RSA-OAEP" },
    rsaKey,
    base64ToBytes(encrypted.encryptedKey),
  )
  const aesKey = await crypto.subtle.importKey(
    "raw",
    rawAesKey,
    AES_PARAMS,
    false,
    ["decrypt"],
  )
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(encrypted.iv) },
    aesKey,
    base64ToBytes(encrypted.ciphertext),
  )
  return JSON.parse(new TextDecoder().decode(plaintext)) as Message
}
