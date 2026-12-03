import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import type { GeneratedCase } from '@/types/cases';

const TOKEN_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

interface VaultCaseEntry {
  fullCase: GeneratedCase;
  roomCode: string;
  votingClosed: boolean;
  revealIssuedAt: number | null;
  createdAt: number;
}

export interface RoomSessionTokenPayload {
  roomCode: string;
  playerId: string;
  isHost: boolean;
  nonce: string;
  iat: number;
  exp: number;
}

interface RevealTokenPayload {
  roomCode: string;
  caseId: string;
  votesCount: number;
  closedAt: number;
  exp: number;
}

interface SealedCaseEnvelope {
  roomCode: string;
  issuedAt: number;
  fullCase: GeneratedCase;
}

const globalForVault = globalThis as unknown as {
  __ebiSecretKey?: Buffer;
  __ebiDevSecretWarned?: boolean;
  __ebiCaseVault?: Map<string, VaultCaseEntry>;
  __ebiRoomUsedCases?: Map<string, string[]>;
};

export const MIN_SESSION_SECRET_LENGTH = 32;

export class SessionSecretConfigError extends Error {
  readonly statusCode = 503;

  constructor(message: string) {
    super(message);
    this.name = 'SessionSecretConfigError';
  }
}

export function isSessionSecretConfigError(
  err: unknown,
): err is SessionSecretConfigError {
  return (
    err instanceof SessionSecretConfigError ||
    (err instanceof Error && err.name === 'SessionSecretConfigError')
  );
}

const caseVault =
  globalForVault.__ebiCaseVault ?? new Map<string, VaultCaseEntry>();
globalForVault.__ebiCaseVault = caseVault;

const roomUsedCases =
  globalForVault.__ebiRoomUsedCases ?? new Map<string, string[]>();
globalForVault.__ebiRoomUsedCases = roomUsedCases;

export function getRoomUsedCaseTemplates(roomCode: string): string[] {
  const key = roomCode.trim().toUpperCase();
  const list = roomUsedCases.get(key);
  return list ? [...list] : [];
}

export function recordRoomUsedCaseTemplate(
  roomCode: string,
  templateId?: string | null,
): void {
  const cleanId = templateId?.trim();
  if (!cleanId) return;
  const key = roomCode.trim().toUpperCase();
  let list = roomUsedCases.get(key);
  if (!list) {
    list = [];
    roomUsedCases.set(key, list);
  }
  list.push(cleanId);
}

function getServerSecretBytes(): Buffer {
  const configuredSecret = process.env.EBI_SESSION_SECRET?.trim() ?? '';

  if (configuredSecret.length >= MIN_SESSION_SECRET_LENGTH) {
    return createHash('sha256').update(`ebi-vault:${configuredSecret}`).digest();
  }

  const reason = !configuredSecret
    ? 'EBI_SESSION_SECRET is not set'
    : `EBI_SESSION_SECRET is too short (${configuredSecret.length} chars; minimum ${MIN_SESSION_SECRET_LENGTH} required)`;

  if (process.env.NODE_ENV === 'production') {
    console.error(
      `[EBI Security] CRITICAL: ${reason}. Configure a strong random EBI_SESSION_SECRET (>= 32 chars) in production environment variables.`,
    );
    throw new SessionSecretConfigError(
      `${reason} in production environment.`,
    );
  }

  if (!globalForVault.__ebiDevSecretWarned) {
    globalForVault.__ebiDevSecretWarned = true;
    console.warn(
      `[EBI Security] Warning: ${reason}. Using an ephemeral local development secret key (valid for this process only).`,
    );
  }

  if (!globalForVault.__ebiSecretKey) {
    globalForVault.__ebiSecretKey = randomBytes(32);
  }
  return globalForVault.__ebiSecretKey;
}

function pruneExpiredVault(now: number = Date.now()): void {
  for (const [key, entry] of caseVault.entries()) {
    if (now - entry.createdAt > TOKEN_TTL_MS) {
      caseVault.delete(key);
    }
  }
}

function signPayload(payloadObj: unknown): string {
  const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getServerSecretBytes())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedPayload<T>(token: string | null | undefined): T | null {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;

  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = createHmac('sha256', getServerSecretBytes())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

export function issueRoomSessionToken(params: {
  roomCode: string;
  playerId: string;
  isHost: boolean;
  now?: number;
}): string {
  const now = params.now ?? Date.now();
  const payload: RoomSessionTokenPayload = {
    roomCode: params.roomCode.trim().toUpperCase(),
    playerId: params.playerId.trim(),
    isHost: Boolean(params.isHost),
    nonce: randomBytes(8).toString('hex'),
    iat: now,
    exp: now + TOKEN_TTL_MS,
  };
  return `ebi_rt_${signPayload(payload)}`;
}

export function verifyRoomSessionToken(
  token: string | null | undefined,
  expectedRoomCode?: string,
  now: number = Date.now(),
): RoomSessionTokenPayload | null {
  if (!token || !token.startsWith('ebi_rt_')) return null;
  const payload = verifySignedPayload<RoomSessionTokenPayload>(
    token.slice('ebi_rt_'.length),
  );
  if (!payload) return null;
  if (typeof payload.exp !== 'number' || now > payload.exp) return null;
  if (
    expectedRoomCode &&
    payload.roomCode !== expectedRoomCode.trim().toUpperCase()
  ) {
    return null;
  }
  return payload;
}

export function sealCaseForServer(
  fullCase: GeneratedCase,
  roomCode: string,
  now: number = Date.now(),
): string {
  const cleanRoomCode = roomCode.trim().toUpperCase();
  pruneExpiredVault(now);
  caseVault.set(`${cleanRoomCode}::${fullCase.id}`, {
    fullCase,
    roomCode: cleanRoomCode,
    votingClosed: false,
    revealIssuedAt: null,
    createdAt: now,
  });

  const key = getServerSecretBytes();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const envelope: SealedCaseEnvelope = {
    roomCode: cleanRoomCode,
    issuedAt: now,
    fullCase,
  };
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(envelope), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `ebi_cs_${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function unsealCaseForServer(params: {
  caseSeal?: string | null;
  roomCode: string;
  caseId?: string | null;
  now?: number;
}): GeneratedCase | null {
  const now = params.now ?? Date.now();
  const cleanRoomCode = params.roomCode.trim().toUpperCase();
  pruneExpiredVault(now);

  if (params.caseId) {
    const stored = caseVault.get(`${cleanRoomCode}::${params.caseId}`);
    if (stored) {
      return stored.fullCase;
    }
  }

  const rawSeal = params.caseSeal?.trim();
  if (!rawSeal || !rawSeal.startsWith('ebi_cs_')) return null;
  const parts = rawSeal.slice('ebi_cs_'.length).split('.');
  if (parts.length !== 3) return null;

  try {
    const key = getServerSecretBytes();
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(decrypted) as SealedCaseEnvelope;

    if (parsed.roomCode !== cleanRoomCode) return null;
    if (now - parsed.issuedAt > TOKEN_TTL_MS) return null;
    if (params.caseId && parsed.fullCase.id !== params.caseId) return null;

    // Warm local vault cache
    caseVault.set(`${cleanRoomCode}::${parsed.fullCase.id}`, {
      fullCase: parsed.fullCase,
      roomCode: cleanRoomCode,
      votingClosed: false,
      revealIssuedAt: null,
      createdAt: parsed.issuedAt,
    });

    return parsed.fullCase;
  } catch (err) {
    if (isSessionSecretConfigError(err)) {
      throw err;
    }
    return null;
  }
}

export function issueRevealAuthorizationToken(params: {
  roomCode: string;
  caseId: string;
  votesCount: number;
  eligibleVotersCount: number;
  now?: number;
}): string | null {
  if (params.eligibleVotersCount > 0 && params.votesCount < 1) {
    return null;
  }

  const now = params.now ?? Date.now();
  const cleanRoomCode = params.roomCode.trim().toUpperCase();
  const existing = caseVault.get(`${cleanRoomCode}::${params.caseId}`);
  if (existing) {
    existing.votingClosed = true;
    existing.revealIssuedAt = now;
  }

  const payload: RevealTokenPayload = {
    roomCode: cleanRoomCode,
    caseId: params.caseId,
    votesCount: params.votesCount,
    closedAt: now,
    exp: now + TOKEN_TTL_MS,
  };
  return `ebi_rv_${signPayload(payload)}`;
}

export function verifyRevealAuthorizationToken(params: {
  revealToken?: string | null;
  roomCode: string;
  caseId: string;
  now?: number;
}): boolean {
  const now = params.now ?? Date.now();
  const cleanRoomCode = params.roomCode.trim().toUpperCase();
  const raw = params.revealToken?.trim();
  if (!raw || !raw.startsWith('ebi_rv_')) return false;

  const payload = verifySignedPayload<RevealTokenPayload>(
    raw.slice('ebi_rv_'.length),
  );
  if (!payload) return false;
  if (payload.roomCode !== cleanRoomCode) return false;
  if (payload.caseId !== params.caseId) return false;
  if (typeof payload.exp !== 'number' || now > payload.exp) return false;
  if (typeof payload.closedAt !== 'number' || payload.closedAt > now + 5000) {
    return false;
  }

  const stored = caseVault.get(`${cleanRoomCode}::${params.caseId}`);
  if (stored && !stored.votingClosed) {
    stored.votingClosed = true;
    stored.revealIssuedAt = payload.closedAt;
  }

  return true;
}

export function resetServerVaultForTests(): void {
  caseVault.clear();
  roomUsedCases.clear();
  globalForVault.__ebiSecretKey = undefined;
  globalForVault.__ebiDevSecretWarned = false;
  const g = globalThis as unknown as { __ebiRoomsStore?: Map<string, unknown> };
  g.__ebiRoomsStore?.clear();
}
