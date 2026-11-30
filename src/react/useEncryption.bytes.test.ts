import { describe, it, expect, beforeEach } from "vitest";

import {
  clearAllEncryptionKeys,
  decryptDataBytes,
  decryptDataBytesFromBytes,
  encryptData,
  encryptDataBytes,
  requestEncryptionKey,
} from "./useEncryption";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const Buffer: any;

const ADDRESS = "0x1234567890123456789012345678901234567890";
const signMessage = async (message: string): Promise<string> =>
  `0x${Buffer.from(message).toString("hex").padStart(130, "0")}`;

const PLAIN = new Uint8Array([0x00, 0xff, 0xfe, 0x01, 0x80, 0x7f, 0x10, 0x20, 0x30, 0x40]);

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) out[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  return out;
}

describe("bytes-in crypto variants", () => {
  beforeEach(async () => {
    clearAllEncryptionKeys();
    await requestEncryptionKey(ADDRESS, signMessage);
  });

  it("round-trips encryptDataBytes -> decryptDataBytesFromBytes byte-for-byte", async () => {
    const encrypted = await encryptDataBytes(PLAIN, ADDRESS);
    const decrypted = await decryptDataBytesFromBytes(encrypted, ADDRESS);
    expect(Array.from(decrypted)).toEqual(Array.from(PLAIN));
  });

  it("produces a wire format the existing hex decryptDataBytes can read", async () => {
    const encrypted = await encryptDataBytes(PLAIN, ADDRESS);
    const decrypted = await decryptDataBytes(bytesToHex(encrypted), ADDRESS);
    expect(Array.from(decrypted)).toEqual(Array.from(PLAIN));
  });

  it("reads the wire format the existing hex encryptData produces", async () => {
    const hex = await encryptData(PLAIN, ADDRESS);
    const decrypted = await decryptDataBytesFromBytes(hexToBytes(hex), ADDRESS);
    expect(Array.from(decrypted)).toEqual(Array.from(PLAIN));
  });

  it("rejects an invalid wallet address on encrypt", async () => {
    await expect(encryptDataBytes(PLAIN, "0x123")).rejects.toThrow();
  });

  it("keys a Solana wallet from its 64-byte ed25519 signature and round-trips under it", async () => {
    const solana = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
    const ed25519Signature = async (): Promise<string> => `0x${"ab".repeat(64)}`;
    await requestEncryptionKey(solana, ed25519Signature);

    const encrypted = await encryptDataBytes(PLAIN, solana);
    const decrypted = await decryptDataBytesFromBytes(encrypted, solana);
    expect(Array.from(decrypted)).toEqual(Array.from(PLAIN));
    await expect(decryptDataBytesFromBytes(encrypted, ADDRESS)).rejects.toThrow();
  });

  it("rejects a Solana-looking address with characters outside base58", async () => {
    await expect(
      encryptDataBytes(PLAIN, "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJos0AsU")
    ).rejects.toThrow(/Invalid wallet address/);
    await expect(encryptDataBytes(PLAIN, "7xKXtg2CW87d")).rejects.toThrow(/Invalid wallet address/);
  });

  it("accepts only base58 that decodes to a 32-byte Solana public key", async () => {
    const systemProgram = "1".repeat(32);
    await requestEncryptionKey(systemProgram, async () => `0x${"cd".repeat(64)}`);
    await expect(encryptDataBytes(PLAIN, systemProgram)).resolves.toBeInstanceOf(Uint8Array);

    await expect(encryptDataBytes(PLAIN, "1".repeat(33))).rejects.toThrow(/Invalid wallet address/);
    await expect(
      encryptDataBytes(PLAIN, "abcdef123456789abcdef123456789abcdef1234")
    ).rejects.toThrow(/Invalid wallet address/);
  });

  it("throws on garbage/empty ciphertext rather than returning a wrong result", async () => {
    await expect(decryptDataBytesFromBytes(new Uint8Array(0), ADDRESS)).rejects.toThrow();
    await expect(
      decryptDataBytesFromBytes(
        new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]),
        ADDRESS
      )
    ).rejects.toThrow();
  });

  it("rejects a tampered ciphertext (GCM auth failure, not a wrong plaintext)", async () => {
    const encrypted = await encryptDataBytes(PLAIN, ADDRESS);
    const tampered = new Uint8Array(encrypted);
    tampered[tampered.length - 1] ^= 0x01;
    await expect(decryptDataBytesFromBytes(tampered, ADDRESS)).rejects.toThrow();
  });
});
