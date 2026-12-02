import { NextRequest, NextResponse } from 'next/server';
import { isValidRoomCode, normalizeRoomCode } from '@/lib/room-code';
import {
  removePlayerFromRoom,
  upsertPlayerInRoom,
} from '@/lib/room-state';
import type { AvatarConfig, AvatarExpression, RoomState } from '@/types/game';

export const dynamic = 'force-dynamic';

interface StoredRoomEntry {
  room: RoomState;
  lastTouched: number;
}

// Shared across Next.js dev server / single-instance warm runtime for zero-config local multi-window rooms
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

export async function GET(req: NextRequest) {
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
    room: entry?.room ?? null,
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action?: 'create' | 'join' | 'sync' | 'leave';
      code?: string;
      room?: RoomState;
      player?: {
        id: string;
        name: string;
        avatar: AvatarConfig;
        expression?: AvatarExpression;
        isReady?: boolean;
      };
      playerId?: string;
    };

    const code = normalizeRoomCode(body.code ?? body.room?.code ?? '');
    if (!isValidRoomCode(code)) {
      return NextResponse.json(
        { ok: false, error: 'كود الغرفة غير صحيح.' },
        { status: 400 },
      );
    }

    const now = Date.now();
    pruneExpiredRooms(now);
    const existing = roomsStore.get(code)?.room ?? null;

    if (body.action === 'create' && body.room) {
      roomsStore.set(code, { room: body.room, lastTouched: now });
      return NextResponse.json({ ok: true, room: body.room });
    }

    if (body.action === 'join' && body.player) {
      if (!existing) {
        return NextResponse.json({ ok: true, room: null });
      }
      const updated = upsertPlayerInRoom(existing, body.player, now);
      roomsStore.set(code, { room: updated, lastTouched: now });
      return NextResponse.json({ ok: true, room: updated });
    }

    if (body.action === 'sync' && body.room) {
      // Preserve any newly joined players if an older snapshot arrives from host
      if (existing) {
        const mergedPlayers = [...body.room.players];
        for (const p of existing.players) {
          if (!mergedPlayers.some((mp) => mp.id === p.id)) {
            mergedPlayers.push(p);
          }
        }
        const merged: RoomState = {
          ...body.room,
          players: mergedPlayers,
          updatedAt: Math.max(body.room.updatedAt, existing.updatedAt),
        };
        roomsStore.set(code, { room: merged, lastTouched: now });
        return NextResponse.json({ ok: true, room: merged });
      }

      roomsStore.set(code, { room: body.room, lastTouched: now });
      return NextResponse.json({ ok: true, room: body.room });
    }

    if (body.action === 'leave' && body.playerId) {
      if (!existing) {
        return NextResponse.json({ ok: true, room: null });
      }
      const updated = removePlayerFromRoom(existing, body.playerId, now);
      if (updated.players.length === 0) {
        roomsStore.delete(code);
      } else {
        roomsStore.set(code, { room: updated, lastTouched: now });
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
