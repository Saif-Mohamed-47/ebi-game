import { NextRequest, NextResponse } from 'next/server';
import { isValidRoomCode, normalizeRoomCode } from '@/lib/room-code';
import {
  removePlayerFromRoom,
  upsertPlayerInRoom,
} from '@/lib/room-state';
import {
  checkApiRateLimit,
  createRateLimitErrorResponse,
  getClientIpKey,
} from '@/lib/security/rate-limit';
import {
  issueRevealAuthorizationToken,
  issueRoomSessionToken,
  verifyRoomSessionToken,
} from '@/lib/security/server-vault';
import type { AvatarConfig, AvatarExpression, RoomState } from '@/types/game';

export const dynamic = 'force-dynamic';

interface StoredRoomEntry {
  room: RoomState;
  lastTouched: number;
  votingStartedAt: number | null;
  votingClosed: boolean;
}

const globalForRooms = globalThis as unknown as {
  __ebiRoomsStore?: Map<string, StoredRoomEntry>;
};

const roomsStore =
  globalForRooms.__ebiRoomsStore ?? new Map<string, StoredRoomEntry>();
globalForRooms.__ebiRoomsStore = roomsStore;

const ROOM_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours

function pruneExpiredRooms(now: number): void {
  for (const [code, entry] of roomsStore.entries()) {
    if (now - entry.lastTouched > ROOM_TTL_MS) {
      roomsStore.delete(code);
    }
  }
}

/**
 * Ensures any non-reveal room snapshot stored/returned by the room registry never contains solutions.
 */
function scrubRoomActiveCaseIfNeeded(room: RoomState): RoomState {
  if (!room.activeCase || room.phase === 'reveal') {
    return room;
  }
  const ac = room.activeCase;
  return {
    ...room,
    activeCase: {
      id: ac.id,
      seed: ac.seed,
      category: ac.category,
      bannerText: ac.bannerText,
      settingLabel: ac.settingLabel,
      title: ac.title,
      incidentSummary: ac.incidentSummary,
      suspectCount: ac.suspectCount,
      difficulty: ac.difficulty,
      suspects: ac.suspects.map((s) => ({
        id: s.id,
        name: s.name,
        role: s.role,
        personality: s.personality,
        alibi: s.alibi,
        motive: s.motive,
        avatar: s.avatar,
      })),
      clues: ac.clues.map((c) => ({
        id: c.id,
        round: c.round,
        title: c.title,
        description: c.description,
      })),
      discussionPrompts: ac.discussionPrompts,
      generationMeta: {
        ...ac.generationMeta,
        verifierConclusion: 'تم فحص التناسق المنطقي للأدلة وحجج الغياب بنجاح.',
      },
    },
  };
}

export async function GET(req: NextRequest) {
  const ip = getClientIpKey(req);
  const rl = checkApiRateLimit('rooms_get', ip, {
    maxRequests: 120,
    windowMs: 60 * 1000,
  });
  if (!rl.allowed) {
    return createRateLimitErrorResponse(rl.retryAfterSeconds);
  }

  const rawCode = req.nextUrl.searchParams.get('code') ?? '';
  const code = normalizeRoomCode(rawCode);
  if (!isValidRoomCode(code)) {
    return NextResponse.json(
      { ok: false, error: 'كود الغرفة غير صحيح.' },
      { status: 400 },
    );
  }

  const now = Date.now();
  pruneExpiredRooms(now);
  const entry = roomsStore.get(code);

  return NextResponse.json({
    ok: true,
    room: entry?.room ? scrubRoomActiveCaseIfNeeded(entry.room) : null,
  });
}

export async function POST(req: NextRequest) {
  const ip = getClientIpKey(req);
  const rl = checkApiRateLimit('rooms_post', ip, {
    maxRequests: 100,
    windowMs: 60 * 1000,
  });
  if (!rl.allowed) {
    return createRateLimitErrorResponse(rl.retryAfterSeconds);
  }

  try {
    const body = (await req.json()) as {
      action?: 'create' | 'join' | 'sync' | 'leave' | 'start_voting' | 'close_voting';
      code?: string;
      room?: RoomState;
      roomToken?: string;
      player?: {
        id: string;
        name: string;
        avatar: AvatarConfig;
        expression?: AvatarExpression;
        isReady?: boolean;
      };
      playerId?: string;
      caseId?: string;
      votesCount?: number;
      eligibleVotersCount?: number;
    };

    const code = normalizeRoomCode(body.code ?? body.room?.code ?? '');
    if (!isValidRoomCode(code)) {
      return NextResponse.json(
        { ok: false, error: 'كود الغرفة غير صحيح.' },
        { status: 400 },
      );
    }

    const headerToken = req.headers.get('x-ebi-room-token');
    const presentedToken = body.roomToken ?? headerToken;

    const now = Date.now();
    pruneExpiredRooms(now);
    const existingEntry = roomsStore.get(code);
    const existing = existingEntry?.room ?? null;

    if (body.action === 'create' && body.room) {
      const safeRoom = scrubRoomActiveCaseIfNeeded(body.room);
      const hostId = safeRoom.hostId;
      roomsStore.set(code, {
        room: safeRoom,
        lastTouched: now,
        votingStartedAt: null,
        votingClosed: false,
      });
      const roomToken = issueRoomSessionToken({
        roomCode: code,
        playerId: hostId,
        isHost: true,
        now,
      });
      return NextResponse.json({ ok: true, room: safeRoom, roomToken });
    }

    if (body.action === 'join' && body.player) {
      const roomToken = issueRoomSessionToken({
        roomCode: code,
        playerId: body.player.id,
        isHost: existing ? existing.hostId === body.player.id : false,
        now,
      });
      if (!existing) {
        return NextResponse.json({ ok: true, room: null, roomToken });
      }
      const updated = scrubRoomActiveCaseIfNeeded(
        upsertPlayerInRoom(existing, body.player, now),
      );
      roomsStore.set(code, {
        room: updated,
        lastTouched: now,
        votingStartedAt: existingEntry?.votingStartedAt ?? null,
        votingClosed: existingEntry?.votingClosed ?? false,
      });
      return NextResponse.json({ ok: true, room: updated, roomToken });
    }

    if (body.action === 'sync' && body.room) {
      const incoming = scrubRoomActiveCaseIfNeeded(body.room);

      if (existing) {
        const verified = verifyRoomSessionToken(presentedToken, code, now);
        // Prevent hijacking an active room if token belongs to a different room or invalid host
        if (
          verified &&
          incoming.hostId !== existing.hostId &&
          !verified.isHost
        ) {
          return NextResponse.json(
            { ok: false, error: 'غير مسموح بتعديل بيانات المضيف للغرفة.' },
            { status: 403 },
          );
        }

        const mergedPlayers = [...incoming.players];
        for (const p of existing.players) {
          if (!mergedPlayers.some((mp) => mp.id === p.id)) {
            mergedPlayers.push(p);
          }
        }
        const merged: RoomState = {
          ...incoming,
          players: mergedPlayers,
          updatedAt: Math.max(incoming.updatedAt, existing.updatedAt),
        };
        roomsStore.set(code, {
          room: merged,
          lastTouched: now,
          votingStartedAt:
            incoming.phase === 'voting'
              ? existingEntry?.votingStartedAt ?? now
              : existingEntry?.votingStartedAt ?? null,
          votingClosed:
            incoming.phase === 'reveal'
              ? true
              : incoming.phase === 'lobby'
                ? false
                : existingEntry?.votingClosed ?? false,
        });
        return NextResponse.json({ ok: true, room: merged });
      }

      // First-time room registration via sync (host bootstrap)
      roomsStore.set(code, {
        room: incoming,
        lastTouched: now,
        votingStartedAt: incoming.phase === 'voting' ? now : null,
        votingClosed: incoming.phase === 'reveal',
      });
      const issuedToken = issueRoomSessionToken({
        roomCode: code,
        playerId: incoming.hostId,
        isHost: true,
        now,
      });
      return NextResponse.json({
        ok: true,
        room: incoming,
        roomToken: issuedToken,
      });
    }

    if (body.action === 'start_voting') {
      const verified = verifyRoomSessionToken(presentedToken, code, now);
      if (!verified || !verified.isHost) {
        return NextResponse.json(
          { ok: false, error: 'المضيف فقط يقدر يبدأ مرحلة التصويت.' },
          { status: 403 },
        );
      }

      if (existingEntry) {
        existingEntry.votingStartedAt = now;
        existingEntry.votingClosed = false;
        existingEntry.lastTouched = now;
        existingEntry.room = {
          ...existingEntry.room,
          phase: 'voting',
          updatedAt: now,
        };
      }
      return NextResponse.json({ ok: true, startedAt: now });
    }

    if (body.action === 'close_voting') {
      const verified = verifyRoomSessionToken(presentedToken, code, now);
      if (!verified || !verified.isHost) {
        return NextResponse.json(
          { ok: false, error: 'المضيف فقط يقدر يقفل التصويت ويكشف الحقيقة.' },
          { status: 403 },
        );
      }

      const caseId =
        body.caseId?.trim() || existing?.activeCase?.id || '';
      if (!caseId) {
        return NextResponse.json(
          { ok: false, error: 'بيانات القضية مطلوبة لإغلاق التصويت.' },
          { status: 400 },
        );
      }

      const votesCount =
        typeof body.votesCount === 'number'
          ? body.votesCount
          : existing?.voting?.votes.length ?? 0;
      const eligibleVotersCount =
        typeof body.eligibleVotersCount === 'number'
          ? body.eligibleVotersCount
          : existing
            ? existing.players.filter(
                (p) => !(existing.investigation?.blockedVoterIds ?? []).includes(p.id),
              ).length
            : 1;

      const revealToken = issueRevealAuthorizationToken({
        roomCode: code,
        caseId,
        votesCount,
        eligibleVotersCount,
        now,
      });

      if (!revealToken) {
        return NextResponse.json(
          {
            ok: false,
            error: 'لازم يتسجل صوت واحد على الأقل قبل قفل التصويت وكشف الحل.',
          },
          { status: 400 },
        );
      }

      if (existingEntry) {
        existingEntry.votingClosed = true;
        existingEntry.lastTouched = now;
      }

      return NextResponse.json({ ok: true, revealToken });
    }

    if (body.action === 'leave' && body.playerId) {
      if (!existing) {
        return NextResponse.json({ ok: true, room: null });
      }
      const updated = removePlayerFromRoom(existing, body.playerId, now);
      if (updated.players.length === 0) {
        roomsStore.delete(code);
      } else {
        roomsStore.set(code, {
          room: updated,
          lastTouched: now,
          votingStartedAt: existingEntry?.votingStartedAt ?? null,
          votingClosed: existingEntry?.votingClosed ?? false,
        });
      }
      return NextResponse.json({ ok: true, room: updated });
    }

    return NextResponse.json(
      { ok: false, error: 'طلب غير صالح.' },
      { status: 400 },
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: 'تعذر تحديث بيانات الغرفة.' },
      { status: 500 },
    );
  }
}
