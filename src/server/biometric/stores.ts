/// <reference types="node" />
/**
 * Storage for the biometric gateway, behind interfaces so it can be swapped
 * for a database later.
 *
 *  DeviceKeyStore   enrolled PUBLIC keys, one per (userId, deviceId).
 *                   Default: JSON file, so a server restart does not force
 *                   the phone to re-enroll.  Holds no biometric data and no
 *                   private keys: a device only ever sends its public key.
 *  EphemeralStore   challenges and receipts: short-lived and single-use.
 *                   take*() must be ATOMIC: two concurrent calls for the same
 *                   id can never both get the record.
 *
 * Implementations:
 *   local  (this file)     JSON file + memory, for one server on one machine.
 *   redis  (redisStores.ts) Upstash Redis over HTTPS, for EAS Hosting, where
 *                           API routes run on Cloudflare Workers and neither
 *                           memory nor node:fs is durable or shared.
 * Selection happens in http.ts.
 *
 * Every store method is async and may throw StoreUnavailableError; the
 * gateway turns that into a rejected request (fail closed).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SignatureAlgorithm, SignerKind } from '../../lib/biometric/protocol';

export type DeviceKeyRecord = {
  userId: string;
  deviceId: string;
  algorithm: SignatureAlgorithm;
  /** X.509 SubjectPublicKeyInfo DER, base64. */
  publicKey: string;
  signerKind: SignerKind;
  /** Increments on every re-enrollment; outstanding challenges bind to it. */
  keyVersion: number;
  enrolledAt: number;
  revokedAt: number | null;
};

/** The backing store could not be reached, timed out or errored.  Always a rejection. */
export class StoreUnavailableError extends Error {
  constructor(message = 'Biometric store unavailable.') {
    super(message);
    this.name = 'StoreUnavailableError';
  }
}

export interface DeviceKeyStore {
  get(userId: string, deviceId: string): Promise<DeviceKeyRecord | null>;
  put(record: DeviceKeyRecord): Promise<void>;
}

export type ChallengeRecord = {
  challengeId: string;
  challenge: string;
  userId: string;
  deviceId: string;
  keyVersion: number;
  draftHash: string;
  nonce: string;
  expiresAt: number;
  used: boolean;
};

export type ReceiptRecord = {
  receiptId: string;
  userId: string;
  deviceId: string;
  draftHash: string;
  expiresAt: number;
  redeemed: boolean;
};

export interface EphemeralStore {
  /** Store a challenge until record.expiresAt. */
  putChallenge(record: ChallengeRecord): Promise<void>;
  /**
   * Atomically consume a challenge.  Returns the stored record (used:false)
   * the first time; a record with used:true if it was consumed before and the
   * store still remembers that; or null if unknown or expired.
   */
  takeChallenge(challengeId: string): Promise<ChallengeRecord | null>;
  /** Store a receipt until record.expiresAt. */
  putReceipt(record: ReceiptRecord): Promise<void>;
  /** Atomically consume a receipt (same contract as takeChallenge). */
  takeReceipt(receiptId: string): Promise<ReceiptRecord | null>;
  /**
   * Drop outstanding challenges for a device (re-enrollment / revocation).
   * Stores that cannot enumerate may no-op: the gateway also rejects any
   * challenge whose keyVersion no longer matches, or whose device is revoked.
   */
  invalidateDevice(userId: string, deviceId: string): Promise<void>;
}

const keyOf = (userId: string, deviceId: string) => `${userId}\u0000${deviceId}`;

export class MemoryDeviceKeyStore implements DeviceKeyStore {
  protected records = new Map<string, DeviceKeyRecord>();
  async get(userId: string, deviceId: string) {
    const r = this.records.get(keyOf(userId, deviceId));
    return r ? { ...r } : null;
  }
  async put(record: DeviceKeyRecord) {
    this.records.set(keyOf(record.userId, record.deviceId), { ...record });
  }
}

/** Persists public keys to a JSON file (written atomically via a temp file + rename). */
export class JsonFileDeviceKeyStore extends MemoryDeviceKeyStore {
  private loaded: Promise<void> | null = null;
  private writing: Promise<void> = Promise.resolve();
  constructor(private readonly filePath: string) { super(); }

  private load() {
    this.loaded ??= (async () => {
      try {
        const text = await fs.readFile(this.filePath, 'utf8');
        const data = JSON.parse(text) as { devices?: DeviceKeyRecord[] };
        for (const r of data.devices ?? []) this.records.set(keyOf(r.userId, r.deviceId), r);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    })();
    return this.loaded;
  }

  async get(userId: string, deviceId: string) {
    await this.load();
    return super.get(userId, deviceId);
  }

  async put(record: DeviceKeyRecord) {
    await this.load();
    await super.put(record);
    const snapshot = JSON.stringify({ version: 1, devices: [...this.records.values()] }, null, 2);
    // Serialise writes so concurrent enrollments cannot interleave.
    this.writing = this.writing.then(async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      await fs.writeFile(tmp, snapshot, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, this.filePath);
    });
    await this.writing;
  }
}

export class MemoryEphemeralStore implements EphemeralStore {
  private challenges = new Map<string, ChallengeRecord>();
  private receipts = new Map<string, ReceiptRecord>();
  constructor(private readonly now: () => number = Date.now) {}

  private sweep() {
    const t = this.now();
    // Keep used/expired entries briefly so a replay still reads as "used", then drop.
    for (const [id, c] of this.challenges) if (c.expiresAt + 10 * 60_000 < t) this.challenges.delete(id);
    for (const [id, r] of this.receipts) if (r.expiresAt + 10 * 60_000 < t) this.receipts.delete(id);
  }

  async putChallenge(record: ChallengeRecord) { this.sweep(); this.challenges.set(record.challengeId, { ...record }); }

  // JS runs one call at a time per process, so read-and-mark here is atomic.
  async takeChallenge(challengeId: string) {
    const c = this.challenges.get(challengeId);
    if (!c) return null;
    const snapshot = { ...c };
    c.used = true;
    return snapshot;
  }

  async putReceipt(record: ReceiptRecord) { this.sweep(); this.receipts.set(record.receiptId, { ...record }); }

  async takeReceipt(receiptId: string) {
    const r = this.receipts.get(receiptId);
    if (!r) return null;
    const snapshot = { ...r };
    r.redeemed = true;
    return snapshot;
  }

  async invalidateDevice(userId: string, deviceId: string) {
    for (const c of this.challenges.values()) if (c.userId === userId && c.deviceId === deviceId) c.used = true;
  }
}
