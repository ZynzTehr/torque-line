/**
 * Ported from ZynzTehr/fleet-pulse@88e9f01 src/js/services/crypto.js.
 * AES-256-GCM + PBKDF2-SHA-256 backup encryption/decryption using Web Crypto API.
 * Decryption runs strictly in the browser so backup passwords never leave the user's device.
 */

const PBKDF2_ITERATIONS = 100000;

export interface EncryptedBackupEnvelope {
  version: number;
  format: "encrypted";
  algorithm: string;
  kdf: string;
  iterations?: number;
  salt: string;
  iv: string;
  ciphertext: string;
  exportedAt?: string;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveKey(
  password: string,
  saltBytes: Uint8Array,
  iterations = PBKDF2_ITERATIONS,
  usage: KeyUsage[] = ["encrypt"],
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveKey"],
  );
  return globalThis.crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes as BufferSource,
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    usage,
  );
}

export function isEncryptedBackup(payload: unknown): payload is EncryptedBackupEnvelope {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as Record<string, unknown>;
  return Boolean(
    p.format === "encrypted"
    && typeof p.ciphertext === "string"
    && typeof p.iv === "string"
    && typeof p.salt === "string",
  );
}

export async function encryptBackup(dataObject: unknown, password: string): Promise<EncryptedBackupEnvelope> {
  if (!password || typeof password !== "string" || !password.trim()) {
    throw new Error("A password is required to encrypt the backup.");
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, PBKDF2_ITERATIONS, ["encrypt"]);
  const plainBytes = new TextEncoder().encode(JSON.stringify(dataObject));
  const cipherBuffer = await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plainBytes);
  return {
    version: 1,
    format: "encrypted",
    algorithm: "AES-256-GCM",
    kdf: "PBKDF2-SHA-256",
    iterations: PBKDF2_ITERATIONS,
    salt: uint8ArrayToBase64(salt),
    iv: uint8ArrayToBase64(iv),
    ciphertext: uint8ArrayToBase64(new Uint8Array(cipherBuffer)),
    exportedAt: new Date().toISOString(),
  };
}

export async function decryptBackup(encryptedPayload: unknown, password: string): Promise<unknown> {
  if (!isEncryptedBackup(encryptedPayload)) {
    throw new Error("Invalid backup file: not an encrypted payload.");
  }
  if (!password || typeof password !== "string") {
    throw new Error("Please enter the password to decrypt this backup.");
  }
  try {
    const salt = base64ToUint8Array(encryptedPayload.salt);
    const iv = base64ToUint8Array(encryptedPayload.iv);
    const cipherBytes = base64ToUint8Array(encryptedPayload.ciphertext);
    const iterations = Number(encryptedPayload.iterations) || PBKDF2_ITERATIONS;
    const key = await deriveKey(password, salt, iterations, ["decrypt"]);
    const plainBuffer = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      cipherBytes as BufferSource,
    );
    return JSON.parse(new TextDecoder().decode(plainBuffer));
  } catch {
    throw new Error("Incorrect password or corrupted backup file.");
  }
}
