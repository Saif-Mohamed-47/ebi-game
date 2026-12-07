'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Check,
  Copy,
  Crown,
  Dices,
  FileWarning,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sliders,
  Smartphone,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { EbiLogo } from '@/components/EbiLogo';
import { buildCaseCacheKey } from '@/lib/cache/case-cache';
import { GameStageStepper } from '@/components/GameStageStepper';
import { AvatarBuilder } from '@/components/avatar/AvatarBuilder';
import { PlayerAvatar } from '@/components/avatar/PlayerAvatar';
import { CaseBriefingPanel } from '@/components/case/CaseBriefingPanel';
import { BootstrapBlockedCard } from '@/components/room/BootstrapBlockedCard';
import { resolveInviteMode } from '@/lib/duel/duel-wiring';
import { DuelRoom } from '@/components/duel/DuelRoom';
import { InterrogationRoom } from '@/components/interrogation/InterrogationRoom';
import { DiscussionRoom } from '@/components/investigation/DiscussionRoom';
import { StagedRevealPanel } from '@/components/results/StagedRevealPanel';
import { VotingPanel } from '@/components/results/VotingPanel';
import {
  DEFAULT_AVATAR_CONFIG,
  EXPRESSIONS,
  loadLocalPlayerProfile,
  randomizeAvatar,
  saveLocalPlayerProfile,
} from '@/lib/avatar';
import {
  MAX_SUSPECTS,
  MIN_SUSPECTS,
  computeDifficultyProfile,
} from '@/lib/difficulty';
import {
  CASE_CATEGORY_OPTIONS,
  EGYPTIAN_SETTING_OPTIONS,
} from '@/lib/game-options';
import { USER_MESSAGES } from '@/lib/errors/user-messages';
import {
  mergeRevealIntoCase,
  sanitizeCaseForClient,
} from '@/lib/cases/case-sanitizer';
import {
  BOOTSTRAP_RETRY_BACKOFFS_MS,
  HOST_TOKEN_LOST_MESSAGE_AR,
  describeBootstrapFailure,
  resolveBootstrapFailureReason,
  resolveBootstrapSource,
  resolveBootstrapTerminalState,
  resolveRejoinOutcome,
  type BootstrapFailureReason,
} from '@/lib/realtime/bootstrap';
import {
  resolveHostSession,
  resolveRevealView,
  type HostSessionState,
} from '@/lib/realtime/host-session';
import { getHolderPresence } from '@/lib/room-presence';
import {
  BOOTSTRAP_TIMEOUT_MS,
  advancePhaseOnServer,
  bootstrapWithTimeout,
  mutateRoomRequest,
  submitStartVotingToServer,
} from '@/lib/realtime/room-sync';
import {
  parseRoomSimParams,
  resolveRoomSimAccess,
  type RoomSimRequest,
} from '@/lib/realtime/room-sim';
import {
  clearRoomLocalState,
  connectRoomTransport,
  fetchRoomFromLocalServer,
  isSnapshotTrustworthy,
  loadRoomSnapshotEnvelopeLocal,
  saveRoomSnapshotLocal,
  type RoomTransportHandle,
  type RoomWireMessage,
} from '@/lib/realtime/room-transport';
import {
  loadRoomTokenLocal,
  saveRoomTokenLocal,
} from '@/lib/security/client-session';
import {
  shouldRetryJoin,
  toJoinFailureFromResponse,
} from '@/lib/security/join-retry';
import {
  CURRENT_CASE_CACHE_PREFIX,
  purgeLegacyEbiStorage,
} from '@/lib/security/storage-cleanup';
import { generateCaseSeed, generateId, generateRoomCode, isValidRoomCode, normalizeRoomCode } from '@/lib/room-code';
import {
  HEARTBEAT_INTERVAL_MS,
  INTERROGATION_HEARTBEAT_INTERVAL_MS,
  MAX_ROOM_PLAYERS,
  addLocalPassAndPlayPlayer,
  adjustDiscussionDuration,
  appendPlayerTheory,
  applyConfirmedHintToRoom,
  applyHeartbeatSnapshot,
  applyTurnSkippedEvent,
  castPlayerVote,
  closeVotingAndStartReveal,
  createInitialInterrogationState,
  createInitialInvestigationProgress,
  createInitialRoomState,
  extendInterrogationBudget,
  getCurrentTurnPlayer,
  getPresenceAbsentMs,
  getRawTurnSlotPlayer,
  handlePeerDisconnect,
  isAutoSkipSeen,
  isIncomingStateRevOlder,
  isPlayerAbsent,
  markAutoSkipSeen,
  mergeBroadcastRoom,
  mergeServerSnapshot,
  mergeTheoriesById,
  reconcileInterrogationRoster,
  recordInterrogationExchange,
  removePlayerFromRoom,
  resolveAutoSkipAnnouncement,
  resolveRenderPhase,
  setAllPlayersExpression,
  type AutoSkipAnnouncement,
  setRevealStep,
  skipInterrogationTurn,
  startDiscussionPhase,
  startVotingPhase,
  togglePlayerReady,
  unlockNextClueRound,
  updateRoomSettings,
  upsertPlayerInRoom,
  type HeartbeatSnapshotPayload,
} from '@/lib/room-state';
import type {
  CaseRevealPayload,
  CaseServerMeta,
  ClientCaseData,
  GeneratedCase,
} from '@/types/cases';
import type {
  AvatarConfig,
  AvatarExpression,
  ConnectionStatus,
  HintRecord,
  InterrogationReplyMode,
  LocalPlayerProfile,
  RevealStep,
  RoomMode,
  RoomSettings,
  RoomState,
  TransportMode,
} from '@/types/game';

const RECORD_EXCHANGE_TIMEOUT_MS = 25_000;

function isRoomTokenMarkedHost(token: string | null | undefined): boolean {
  if (!token || !token.startsWith('ebi_rt_')) return false;
  const raw = token.slice('ebi_rt_'.length);
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0) return false;
  const b64url = raw.slice(0, dotIdx);
  try {
    const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const json =
      typeof window !== 'undefined' && typeof window.atob === 'function'
        ? window.atob(padded)
        : Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(json) as { isHost?: unknown };
    return parsed.isHost === true;
  } catch {
    return false;
  }
}

function mergePresenceMaps(
  a?: Record<string, number>,
  b?: Record<string, number>,
): Record<string, number> | undefined {
  if (!a && !b) return undefined;
  const out: Record<string, number> = { ...(a ?? {}) };
  for (const [k, ts] of Object.entries(b ?? {})) {
    if (typeof ts === 'number' && Number.isFinite(ts)) {
      out[k] = Math.max(out[k] ?? 0, ts);
    }
  }
  return out;
}

export interface HistoricalCaseOption {
  id: string;
  year: number;
  country: string;
  category: string;
  trick_ar: string;
}

interface RoomLobbyProps {
  rawCode: string;
  initialMode: RoomMode;
  isJoinFlow?: boolean;
  enabledRealOldCount: number;
  caveatDisabledCount: number;
  enabledHistoricalOptions?: HistoricalCaseOption[];
}

interface SessionCheckPayload {
  ok?: boolean;
  role?: 'host' | 'guest';
  code?: string;
  revealAvailable?: boolean;
}

const HOST_ONLY_MUTATIONS = new Set([
  'sync',
  'update_settings',
  'advance_phase',
  'kick_player',
  'start_voting',
  'close_voting',
  'extend_interrogation',
  'duel_start',
]);

export const RoomLobby: React.FC<RoomLobbyProps> = ({
  rawCode,
  initialMode,
  isJoinFlow = false,
  enabledRealOldCount,
  caveatDisabledCount,
  enabledHistoricalOptions = [],
}) => {
  const router = useRouter();
  const code = normalizeRoomCode(rawCode);
  const validCode = isValidRoomCode(code);

  const [profile, setProfile] = useState<LocalPlayerProfile | null>(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [onboardingName, setOnboardingName] = useState('');
  const [onboardingAvatar, setOnboardingAvatar] = useState<AvatarConfig>(
    DEFAULT_AVATAR_CONFIG,
  );

  const [room, setRoom] = useState<RoomState | null>(null);
  const [transportMode, setTransportMode] = useState<TransportMode>(
    initialMode === 'single_phone' ? 'single_device' : 'local_broadcast',
  );
  const [connectionStatus, setConnectionStatus] =
    useState<ConnectionStatus>('connecting');
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Single-phone local player creation state
  const [showAddLocalModal, setShowAddLocalModal] = useState(false);
  const [newLocalName, setNewLocalName] = useState('');
  const [newLocalAvatar, setNewLocalAvatar] = useState<AvatarConfig>(
    DEFAULT_AVATAR_CONFIG,
  );
  const [localPlayerError, setLocalPlayerError] = useState('');

  // Phase 2 case generation state
  const [isGeneratingCase, setIsGeneratingCase] = useState(false);
  const [generationIssue, setGenerationIssue] = useState<{
    message: string;
    code?: string;
    requestId?: string;
  } | null>(null);
  const [lastServerMeta, setLastServerMeta] = useState<CaseServerMeta | null>(
    null,
  );
  const syncPendingRef = useRef<boolean>(false);
  const [forceFallbackMode, setForceFallbackMode] = useState(false);
  const [selectedHistoricalId, setSelectedHistoricalId] = useState('');
  const [aiUnavailablePrompt, setAiUnavailablePrompt] = useState<{
    messageAr: string;
    overrideSeed?: string;
  } | null>(null);

  // Room session token & Phase 5 voting / reveal fetch state
  const [roomToken, setRoomToken] = useState<string | null>(null);
  const [offlinePlayerIds, setOfflinePlayerIds] = useState<string[]>([]);
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState<number>(0);
  const [, setPresenceClockTick] = useState<number>(0);
  const [joinPhase, setJoinPhase] = useState<'idle' | 'checking' | 'failed'>('idle');
  const [copiedSupportInfo, setCopiedSupportInfo] = useState(false);
  const [bootstrapError, setBootstrapError] = useState('');
  const [bootstrapReason, setBootstrapReason] =
    useState<BootstrapFailureReason>('network');
  const [bootstrapSupportLine, setBootstrapSupportLine] = useState<
    string | undefined
  >(undefined);
  const [bootstrapRetryNonce, setBootstrapRetryNonce] = useState(0);
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const [syncState, setSyncState] = useState<'hydrating' | 'synced' | 'error'>('hydrating');
  const [sessionState, setSessionState] = useState<HostSessionState>('unreachable');
  const [isStaleSnapshot, setIsStaleSnapshot] = useState(false);
  const [revealAvailable, setRevealAvailable] = useState(false);
  const [isRecoveringHost, setIsRecoveringHost] = useState(false);
  const [hostRecoveryError, setHostRecoveryError] = useState('');
  const [isSubmittingVote, setIsSubmittingVote] = useState(false);
  const [voteError, setVoteError] = useState('');
  const [isClosingVoting, setIsClosingVoting] = useState(false);
  const [revealError, setRevealError] = useState('');
  const [mutationNotice, setMutationNotice] = useState<{
    code: string;
    message: string;
  } | null>(null);
  const [simVerified, setSimVerified] = useState<RoomSimRequest | null>(null);
  const simVerifiedRef = useRef<RoomSimRequest | null>(null);

  const transportRef = useRef<RoomTransportHandle | null>(null);
  const roomRef = useRef<RoomState | null>(null);
  const localSnapshotSavedAtRef = useRef<number | undefined>(undefined);
  const bootstrapAutoRetryCountRef = useRef<number>(0);
  const roomTokenRef = useRef<string | null>(null);
  const offlineIdsRef = useRef<string[]>([]);
  const serverClockOffsetRef = useRef<number>(0);
  const promotingHostTokenRef = useRef<string | null>(null);
  const usedCaseTemplateIdsRef = useRef<string[]>([]);
  const profileRef = useRef<LocalPlayerProfile | null>(null);
  const initialModeRef = useRef<RoomMode>(initialMode);
  const isJoinFlowRef = useRef<boolean>(isJoinFlow);

  const syncServerClock = useCallback((serverNow?: number) => {
    if (typeof serverNow === 'number' && Number.isFinite(serverNow)) {
      const nextOffset = serverNow - Date.now();
      serverClockOffsetRef.current = nextOffset;
      setServerClockOffsetMs(nextOffset);
    }
  }, []);

  useEffect(() => {
    offlineIdsRef.current = offlinePlayerIds;
  }, [offlinePlayerIds]);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    initialModeRef.current = initialMode;
  }, [initialMode]);

  useEffect(() => {
    isJoinFlowRef.current = isJoinFlow;
  }, [isJoinFlow]);

  useEffect(() => {
    roomTokenRef.current = roomToken;
  }, [roomToken]);

  useEffect(() => {
    roomRef.current = room;
    if (room) {
      saveRoomSnapshotLocal(room);
    }
  }, [room]);

  // Load local player profile & purge legacy storage snapshots
  useEffect(() => {
    purgeLegacyEbiStorage();
    if (typeof window !== 'undefined' && validCode) {
      try {
        const rawUsed = window.sessionStorage.getItem(`ebi_used_cases_v1_${code}`);
        if (rawUsed) {
          const parsedUsed = JSON.parse(rawUsed);
          if (Array.isArray(parsedUsed)) {
            usedCaseTemplateIdsRef.current = parsedUsed.filter(
              (x): x is string => typeof x === 'string' && x.trim().length > 0,
            );
          }
        }
      } catch {
        // Ignore sessionStorage errors
      }
    }
    const loaded = loadLocalPlayerProfile();
    setProfile(loaded);
    setOnboardingName(loaded.name);
    setOnboardingAvatar(loaded.avatar);
    if (!loaded.name.trim()) {
      setNeedsOnboarding(true);
    }
  }, [code, validCode]);

  // Initialize room & transport once profile id is ready and onboarded
  const applyServerRoomState = useCallback((serverRoom: RoomState) => {
    const savedAt = localSnapshotSavedAtRef.current;
    const nowEst = Date.now() + serverClockOffsetRef.current;
    localSnapshotSavedAtRef.current = undefined;
    setSyncState('synced');
    setRoom((prev) => {
      if (
        prev &&
        prev.activeCase?.id &&
        prev.activeCase.id === serverRoom.activeCase?.id &&
        prev.interrogation &&
        serverRoom.interrogation
      ) {
        const prevTurn = prev.interrogation.turnIndex ?? 0;
        const srvTurn = serverRoom.interrogation.turnIndex ?? 0;
        const prevUsed =
          prev.interrogation.questionsUsed ?? prev.interrogation.messages.length;
        const srvUsed =
          serverRoom.interrogation.questionsUsed ??
          serverRoom.interrogation.messages.length;
        if (
          process.env.NODE_ENV !== 'production' &&
          (srvTurn < prevTurn ||
            srvUsed < prevUsed ||
            serverRoom.interrogation.messages.length <
              prev.interrogation.messages.length)
        ) {
          console.warn('[EBI applyServerRoomState] server interrogation behind local', {
            prevTurn,
            srvTurn,
            prevUsed,
            srvUsed,
            prevMessages: prev.interrogation.messages.length,
            srvMessages: serverRoom.interrogation.messages.length,
          });
        }
      }
      const merged = prev
        ? isIncomingStateRevOlder(prev, serverRoom) &&
          serverRoom.phase === prev.phase
          ? prev
          : mergeServerSnapshot(prev, serverRoom, {
              localSavedAt: savedAt,
              now: nowEst,
            })
        : serverRoom;
      if (
        merged.activeCase?.id &&
        merged.activeCase.id === serverRoom.activeCase?.id &&
        merged.interrogation &&
        ((merged.interrogation.turnIndex ?? 0) >
          (serverRoom.interrogation?.turnIndex ?? 0) ||
          (merged.interrogation.questionsUsed ??
            merged.interrogation.messages.length) >
            (serverRoom.interrogation?.questionsUsed ??
              serverRoom.interrogation?.messages.length ??
              0) ||
          merged.interrogation.messages.length >
            (serverRoom.interrogation?.messages.length ?? 0))
      ) {
        syncPendingRef.current = true;
      }
      roomRef.current = merged;
      saveRoomSnapshotLocal(merged);
      return merged;
    });
  }, []);

  const mutateRoom = useCallback(
    async (
      action: string,
      payload?: Record<string, unknown>,
      options?: { timeoutMs?: number },
    ): Promise<RoomState> => {
      const current = roomRef.current;
      const activeToken = roomTokenRef.current ?? '';
      if (!current) {
        throw Object.assign(new Error('الغرفة غير جاهزة حالياً.'), {
          code: 'room_missing',
        });
      }
      if (
        HOST_ONLY_MUTATIONS.has(action) &&
        current.settings.mode !== 'single_phone' &&
        sessionState !== 'host'
      ) {
        const msg = 'جلستك مش جلسة مضيف';
        setMutationNotice({ code: 'host_token_required', message: msg });
        throw Object.assign(new Error(msg), { code: 'host_token_required' });
      }

      if (simVerifiedRef.current?.sim === 'store_write') {
        setMutationNotice({
          code: 'store_write_failed',
          message: USER_MESSAGES.store_write_retry_failed,
        });
        throw Object.assign(new Error(USER_MESSAGES.store_write_retry_failed), {
          code: 'store_write_failed',
        });
      }

      const res = await mutateRoomRequest({
        action,
        code: current.code,
        token: activeToken,
        room: current,
        payload,
        timeoutMs: options?.timeoutMs,
        onApplyServerRoom: applyServerRoomState,
        onSyncFromServer: async () => {
          if (!activeToken) return null;
          return fetchRoomFromLocalServer(current.code, activeToken);
        },
      });
      syncServerClock(res.serverNow);

      if (!res.ok || !res.room) {
        const errMsg =
          res.code === 'store_write_failed'
            ? USER_MESSAGES.store_write_retry_failed
            : res.errorMessage || 'تعذر تنفيذ الإجراء على السيرفر.';
        setMutationNotice({ code: res.code, message: errMsg });
        throw Object.assign(new Error(errMsg), { code: res.code });
      }

      setMutationNotice(null);
      const activeProf = profileRef.current;
      if (activeProf && res.room.settings.mode !== 'single_phone') {
        if (res.room.hostId === activeProf.id) {
          void transportRef.current?.send({
            type: 'room:state',
            room: res.room,
            senderId: activeProf.id,
          });
        } else {
          void transportRef.current?.send({
            type: 'room:refresh_from_server',
            senderId: activeProf.id,
          });
        }
      }
      return res.room;
    },
    [applyServerRoomState, sessionState, syncServerClock],
  );

  const activeProfileId = profile?.id ?? '';
  useEffect(() => {
    const activeProfile = profileRef.current;
    if (!validCode || !activeProfile || !activeProfileId || needsOnboarding) return;

    const currentProfile = activeProfile;
    const currentInitialMode = initialModeRef.current;
    const currentIsJoinFlow = isJoinFlowRef.current;

    let cancelled = false;
    let activeHandle: RoomTransportHandle | null = null;
    let autoRetryTimer: number | null = null;

    const scheduleAutoRetry = (allowAutoRetry = true) => {
      if (!allowAutoRetry) {
        if (!cancelled) {
          setBootstrapAttempt((a) => Math.max(1, a));
        }
        return;
      }
      const idx = bootstrapAutoRetryCountRef.current;
      if (idx >= BOOTSTRAP_RETRY_BACKOFFS_MS.length || cancelled) {
        if (!cancelled) {
          setBootstrapAttempt(BOOTSTRAP_RETRY_BACKOFFS_MS.length);
        }
        return;
      }
      const delayMs = BOOTSTRAP_RETRY_BACKOFFS_MS[idx]!;
      bootstrapAutoRetryCountRef.current = idx + 1;
      setBootstrapAttempt(idx + 1);
      autoRetryTimer = window.setTimeout(() => {
        if (!cancelled) {
          setBootstrapRetryNonce((n) => n + 1);
        }
      }, delayMs);
    };

    const bootstrap = async () => {
      if (bootstrapAutoRetryCountRef.current === 0) {
        setBootstrapError('');
        setBootstrapSupportLine(undefined);
      }
      setSyncState('hydrating');
      const localEnvelope = loadRoomSnapshotEnvelopeLocal(code);
      const estNow = Date.now() + serverClockOffsetRef.current;
      const localSnapshot =
        localEnvelope && localEnvelope.room.code === code
          ? localEnvelope.room
          : null;
      const savedToken = loadRoomTokenLocal(code, currentProfile.id);
      if (savedToken && !cancelled) {
        setRoomToken(savedToken);
        roomTokenRef.current = savedToken;
      }

      const simParsed =
        typeof window !== 'undefined'
          ? parseRoomSimParams(window.location.search)
          : null;
      if (simParsed?.sim === 'bootstrap') {
        const simToken = simParsed.simTok ?? savedToken;
        if (simToken) {
          try {
            const sesRes = await fetch('/api/rooms', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-ebi-room-token': simToken,
              },
              body: JSON.stringify({
                action: 'session',
                code,
                roomToken: simToken,
              }),
            });
            const sesJson = (await sesRes.json().catch(() => null)) as {
              role?: string;
              hostTokenValid?: boolean;
            } | null;
            if (
              resolveRoomSimAccess({
                sessionStatus: sesRes.status,
                role: sesJson?.role,
                hostTokenValid: sesJson?.hostTokenValid,
              })
            ) {
              const simReason = simParsed.simReason ?? 'network';
              const desc = describeBootstrapFailure({ reason: simReason });
              if (!cancelled) {
                setSimVerified(simParsed);
                simVerifiedRef.current = simParsed;
                setSyncState('hydrating');
                setBootstrapReason(simReason);
                setBootstrapError(desc.subtitleAr);
                if (desc.autoRetry) {
                  scheduleAutoRetry(true);
                } else {
                  setBootstrapAttempt(1);
                  setJoinPhase('failed');
                }
              }
              return;
            }
          } catch {
            // Fall through to normal bootstrap
          }
        }
        console.warn('[EBI RoomSim] bootstrap simulation rejected: host token required');
      }

      const isSinglePhoneMode =
        currentInitialMode === 'single_phone' ||
        localEnvelope?.room.settings.mode === 'single_phone';

      let initialRoom: RoomState | null = null;
      let joinRejected = false;

      if (isSinglePhoneMode) {
        setSessionState('host');
        setIsStaleSnapshot(false);
        initialRoom =
          localSnapshot && localSnapshot.code === code
            ? localSnapshot
            : createInitialRoomState({
                code,
                mode: 'single_phone',
                hostPlayer: {
                  id: currentProfile.id,
                  name: currentProfile.name,
                  avatar: currentProfile.avatar,
                },
              });

        // Register room session token on server cleanly (if sync fails with stale token after restart, create fresh)
        try {
          let syncRes = await fetch('/api/rooms', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(savedToken ? { 'x-ebi-room-token': savedToken } : {}),
            },
            body: JSON.stringify({
              action: savedToken ? 'sync' : 'create',
              code,
              room: initialRoom,
              roomToken: savedToken ?? undefined,
            }),
          });
          if (!syncRes.ok && savedToken) {
            syncRes = await fetch('/api/rooms', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'create',
                code,
                room: initialRoom,
              }),
            });
          }
          if (syncRes.ok) {
            const syncPayload = (await syncRes.json()) as { roomToken?: string };
            if (syncPayload.roomToken && !cancelled) {
              saveRoomTokenLocal(code, currentProfile.id, syncPayload.roomToken);
              setRoomToken(syncPayload.roomToken);
              roomTokenRef.current = syncPayload.roomToken;
            }
          }
        } catch {
          // Ignore transient bootstrap error
        }
      } else {
        if (currentIsJoinFlow) {
          if (!cancelled) {
            setJoinPhase('checking');
            setBootstrapSupportLine(undefined);
          }
          // Join existing room via POST /api/rooms { action: 'join' } using shouldRetryJoin()
          let joinRes: Response | null = null;
          let joinPayload: {
            ok?: boolean;
            room?: RoomState | null;
            roomToken?: string;
            error?: string;
            messageAr?: string;
            code?: string;
            requestId?: string;
            retryable?: boolean;
          } | null = null;

          const maxJoinAttempts = 2;
          for (let attempt = 0; attempt < maxJoinAttempts; attempt += 1) {
            if (cancelled) return;
            try {
              joinRes = await fetch('/api/rooms', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(savedToken ? { 'x-ebi-room-token': savedToken } : {}),
                },
                body: JSON.stringify({
                  action: 'join',
                  code,
                  roomToken: savedToken ?? undefined,
                  player: {
                    id: currentProfile.id,
                    name: currentProfile.name,
                    avatar: currentProfile.avatar,
                    isReady: false,
                  },
                }),
              });
              joinPayload = (await joinRes.json().catch(() => null)) as {
                ok?: boolean;
                room?: RoomState | null;
                roomToken?: string;
                error?: string;
                messageAr?: string;
                code?: string;
                requestId?: string;
                retryable?: boolean;
              } | null;

              if (joinRes.ok && joinPayload?.ok && joinPayload.room) {
                break;
              }
              if (
                !shouldRetryJoin({
                  status: joinRes.status,
                  retryable: joinPayload?.retryable,
                  attempt,
                  maxAttempts: maxJoinAttempts,
                })
              ) {
                break;
              }
            } catch {
              joinRes = null;
              joinPayload = null;
              if (
                !shouldRetryJoin({
                  status: null,
                  attempt,
                  maxAttempts: maxJoinAttempts,
                })
              ) {
                break;
              }
            }
            await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
          }

          if (joinRes?.ok && joinPayload?.ok && joinPayload.room) {
            initialRoom = joinPayload.room;
            if (initialRoom.settings.mode !== currentInitialMode) {
              console.info('[EBI mode] adopted room mode', {
                code,
                urlMode: currentInitialMode,
                roomMode: initialRoom.settings.mode,
              });
            }
            if (!cancelled) {
              setJoinPhase('idle');
              setBootstrapSupportLine(undefined);
            }
            if (joinPayload.roomToken && !cancelled) {
              saveRoomTokenLocal(code, currentProfile.id, joinPayload.roomToken);
              setRoomToken(joinPayload.roomToken);
              roomTokenRef.current = joinPayload.roomToken;
            }
          } else {
            joinRejected = true;
            const failure = toJoinFailureFromResponse({
              status: joinRes?.status ?? null,
              payload: joinPayload,
            });
            if (failure.code === 'not_found') {
              clearRoomLocalState(code, currentProfile.id);
            }
            if (!cancelled) {
              const reason = resolveBootstrapFailureReason({
                status: joinRes?.status ?? null,
                code: failure.code,
                error: failure.messageAr,
                phase: 'join',
              });
              const desc = describeBootstrapFailure({
                reason,
                errorMessage: failure.messageAr,
              });
              setBootstrapReason(reason);
              setBootstrapSupportLine(
                failure.requestId
                  ? `code: ${failure.code}  requestId: ${failure.requestId}`
                  : `code: ${failure.code}`,
              );
              setBootstrapError(desc.subtitleAr);
              setBootstrapAttempt((a) => Math.max(1, a));
              setJoinPhase('failed');
              setRoom(null);
              roomRef.current = null;
            }
          }
        } else {
          // Host opening or refreshing room
          const serverRoom = await fetchRoomFromLocalServer(code, savedToken);
          if (cancelled) return;

          const resolved = resolveBootstrapSource({
            serverRoom,
            localEnvelope:
              localEnvelope && localEnvelope.room.code === code
                ? localEnvelope
                : null,
            hasToken: Boolean(savedToken),
            now: estNow,
            canRejoin: true,
          });

          if (resolved.source === 'rejoin') {
            let rejoinRes: Response | null = null;
            let rejoinPayload: {
              ok?: boolean;
              room?: RoomState | null;
              roomToken?: string;
              error?: string;
              messageAr?: string;
              code?: string;
              requestId?: string;
            } | null = null;
            const rejoinController = new AbortController();
            const rejoinTimer = window.setTimeout(() => rejoinController.abort(), 8_000);
            try {
              rejoinRes = await fetch('/api/rooms', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: rejoinController.signal,
                body: JSON.stringify({
                  action: 'join',
                  code,
                  player: {
                    id: currentProfile.id,
                    name: currentProfile.name,
                    avatar: currentProfile.avatar,
                    isReady: false,
                  },
                }),
              });
              rejoinPayload = (await rejoinRes.json().catch(() => null)) as {
                ok?: boolean;
                room?: RoomState | null;
                roomToken?: string;
                error?: string;
                messageAr?: string;
                code?: string;
                requestId?: string;
              } | null;
            } catch {
              rejoinRes = null;
              rejoinPayload = null;
            } finally {
              window.clearTimeout(rejoinTimer);
            }
            if (cancelled) return;

            const outcome = resolveRejoinOutcome({
              status: rejoinRes?.status ?? null,
              code: rejoinPayload?.code ?? null,
              error: rejoinPayload?.error ?? rejoinPayload?.messageAr ?? null,
              hasLocalSnapshot: Boolean(resolved.room),
            });

            if (outcome.kind === 'joined' && rejoinPayload?.room) {
              initialRoom = rejoinPayload.room;
              if (rejoinPayload.roomToken) {
                saveRoomTokenLocal(code, currentProfile.id, rejoinPayload.roomToken);
                setRoomToken(rejoinPayload.roomToken);
                roomTokenRef.current = rejoinPayload.roomToken;
              }
              setJoinPhase('idle');
              setBootstrapError('');
              setBootstrapSupportLine(undefined);
            } else if (outcome.kind === 'host_token_lost') {
              setSessionState('host_lost');
              setIsStaleSnapshot(false);
              setSyncState('synced');
              setRoom(null);
              roomRef.current = null;
              return;
            } else if (outcome.kind === 'not_found' || outcome.kind === 'rejected') {
              if (outcome.kind === 'not_found') {
                clearRoomLocalState(code, currentProfile.id);
              }
              const failure = toJoinFailureFromResponse({
                status: rejoinRes?.status ?? null,
                payload: rejoinPayload,
              });
              const reason = resolveBootstrapFailureReason({
                status: rejoinRes?.status ?? null,
                code: failure.code,
                error: failure.messageAr,
                phase: 'rejoin',
              });
              const desc = describeBootstrapFailure({
                reason,
                errorMessage: failure.messageAr,
              });
              setBootstrapReason(reason);
              setBootstrapSupportLine(
                failure.requestId
                  ? `code: ${failure.code}  requestId: ${failure.requestId}`
                  : `code: ${failure.code}`,
              );
              setBootstrapError(desc.subtitleAr);
              setBootstrapAttempt((a) => Math.max(1, a));
              setJoinPhase('failed');
              setRoom(null);
              roomRef.current = null;
              return;
            } else if (outcome.kind === 'retry_snapshot' && resolved.room) {
              const reason = resolveBootstrapFailureReason({
                status: rejoinRes?.status ?? null,
                code: rejoinPayload?.code ?? null,
              });
              setIsStaleSnapshot(true);
              setSessionState('unreachable');
              setRoom(resolved.room);
              roomRef.current = resolved.room;
              setSyncState('hydrating');
              setBootstrapReason(reason);
              setBootstrapError(outcome.messageAr);
              scheduleAutoRetry(describeBootstrapFailure({ reason }).autoRetry);
              return;
            } else {
              const reason = resolveBootstrapFailureReason({
                status: rejoinRes?.status ?? null,
                code: rejoinPayload?.code ?? null,
              });
              setSyncState('hydrating');
              setBootstrapReason(reason);
              setBootstrapError(outcome.messageAr);
              scheduleAutoRetry(describeBootstrapFailure({ reason }).autoRetry);
              return;
            }
          } else if (resolved.source === 'blocked' || !resolved.room) {
            if (!cancelled) {
              setSyncState('hydrating');
              setBootstrapReason('network');
              setBootstrapError('تعذر الاتصال بالغرفة حالياً — جاري إعادة المحاولة تلقائياً...');
              scheduleAutoRetry(true);
            }
            return;
          } else {
            if (resolved.source === 'snapshot') {
              setIsStaleSnapshot(true);
            } else {
              setIsStaleSnapshot(false);
            }
            initialRoom = upsertPlayerInRoom(resolved.room, {
              id: currentProfile.id,
              name: currentProfile.name,
              avatar: currentProfile.avatar,
              isReady: resolved.room.hostId === currentProfile.id,
            });
          }

          // Authoritative session role check via POST /api/rooms { action: 'session' }
          if (!cancelled) {
            let sessStatus: number | null = null;
            let sessJson: SessionCheckPayload | null = null;
            const activeTok = roomTokenRef.current ?? savedToken;
            const sessController = new AbortController();
            const sessTimer = window.setTimeout(() => sessController.abort(), 8_000);
            try {
              const sessRes = await fetch('/api/rooms', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(activeTok ? { 'x-ebi-room-token': activeTok } : {}),
                },
                signal: sessController.signal,
                body: JSON.stringify({
                  action: 'session',
                  code,
                  playerId: currentProfile.id,
                  roomToken: activeTok ?? undefined,
                }),
              });
              sessStatus = sessRes.status;
              sessJson = (await sessRes
                .json()
                .catch(() => null)) as SessionCheckPayload | null;
            } catch {
              sessStatus = null;
              sessJson = null;
            } finally {
              window.clearTimeout(sessTimer);
            }
            if (cancelled) return;
            const resolvedSession = resolveHostSession({
              sessionStatus: sessStatus,
              sessionRole: sessJson?.role ?? null,
              sessionCode: sessJson?.code ?? null,
              localPlayerId: currentProfile.id,
              roomHostId: initialRoom?.hostId ?? localSnapshot?.hostId ?? null,
            });
            setSessionState(resolvedSession.state);
            if (sessJson?.revealAvailable) {
              setRevealAvailable(true);
            }
            if (resolvedSession.state === 'host_lost') {
              setIsStaleSnapshot(false);
              setSyncState('synced');
              setRoom(null);
              roomRef.current = null;
              return;
            }
          }

          if (resolved.source === 'server' && initialRoom.hostId === currentProfile.id && savedToken) {
            try {
              const authRes = await fetch('/api/rooms', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-ebi-room-token': savedToken,
                },
                body: JSON.stringify({
                  action: 'sync',
                  code,
                  room: initialRoom,
                  roomToken: savedToken,
                }),
              });
              if (authRes.ok) {
                const authPayload = (await authRes.json()) as { roomToken?: string };
                if (authPayload.roomToken && !cancelled) {
                  saveRoomTokenLocal(code, currentProfile.id, authPayload.roomToken);
                  setRoomToken(authPayload.roomToken);
                  roomTokenRef.current = authPayload.roomToken;
                }
              }
            } catch {
              // Ignore transient error
            }
          }
        }
      }

      if (cancelled) return;

      if (joinRejected || !initialRoom) {
        setConnectionStatus('offline');
        return;
      }

      bootstrapAutoRetryCountRef.current = 0;
      applyServerRoomState(initialRoom);

      const handleMessage = (msg: RoomWireMessage) => {
        const activeProf = profileRef.current ?? currentProfile;
        const current = roomRef.current;
        if (!current) return;

        if (msg.type === 'theory:append') {
          setRoom((prev) => {
            if (!prev) return prev;
            return appendPlayerTheory(
              prev,
              msg.theory,
              msg.theory.timestamp ?? Date.now(),
            );
          });
          return;
        }

        if (msg.type === 'turn:skipped') {
          setRoom((prev) => {
            if (!prev) return prev;
            const res = applyTurnSkippedEvent(prev, {
              playerId: msg.playerId,
              playerName: msg.playerName,
              at: msg.at,
              turnIndex: msg.turnIndex,
              reason: msg.reason,
            });
            if (res.applied) {
              roomRef.current = res.room;
              saveRoomSnapshotLocal(res.room);
            }
            return res.room;
          });
          return;
        }

        if (msg.type === 'room:refresh_from_server') {
          const tok = roomTokenRef.current;
          if (tok) {
            void fetchRoomFromLocalServer(code, tok).then((sr) => {
              if (sr && !cancelled) {
                handleMessage({
                  type: 'room:state',
                  room: sr,
                  senderId: '__local_server__',
                });
              }
            });
          }
          return;
        }

        if (msg.type === 'room:state') {
          const isDifferentHost = msg.room.hostId !== current.hostId;
          const shouldAdoptHost =
            isDifferentHost &&
            (current.hostId === '__waiting_host__' ||
              isJoinFlowRef.current ||
              msg.room.createdAt <= current.createdAt);

          const sameActiveCase = Boolean(
            current.activeCase?.id &&
              msg.room.activeCase?.id &&
              current.activeCase.id === msg.room.activeCase.id,
          );
          const incomingTurnIndex = msg.room.interrogation?.turnIndex ?? 0;
          const currentTurnIndex = current.interrogation?.turnIndex ?? 0;
          const incomingMessagesLen =
            msg.room.interrogation?.messages?.length ?? 0;
          const currentMessagesLen = current.interrogation?.messages?.length ?? 0;

          // Ignore any stale snapshot carrying a lower turnIndex or fewer messages for the same case
          if (
            !isDifferentHost &&
            sameActiveCase &&
            (incomingTurnIndex < currentTurnIndex ||
              incomingMessagesLen < currentMessagesLen)
          ) {
            return;
          }

          const currentTheories = current.investigation?.theories ?? [];
          const incomingTheories = msg.room.investigation?.theories ?? [];
          const mergedTheories =
            sameActiveCase && msg.room.phase !== 'lobby'
              ? mergeTheoriesById(currentTheories, incomingTheories)
              : incomingTheories;
          const hasTheoryDelta = mergedTheories.length !== currentTheories.length;

          const hasInterrogationProgress =
            sameActiveCase &&
            Boolean(msg.room.interrogation || current.interrogation) &&
            (incomingTurnIndex >= currentTurnIndex ||
              incomingMessagesLen >= currentMessagesLen);

          const shouldUpdateSameHost =
            !isDifferentHost &&
            (msg.room.updatedAt > current.updatedAt ||
              hasInterrogationProgress ||
              hasTheoryDelta);

          if (shouldAdoptHost || shouldUpdateSameHost) {
            const combinedPresence = mergePresenceMaps(
              current.presence,
              msg.room.presence,
            );
            if (combinedPresence) {
              const estNow = Date.now() + serverClockOffsetRef.current;
              const absentWindow = getPresenceAbsentMs(msg.room.phase);
              setOfflinePlayerIds((prev) =>
                prev.filter((id) => {
                  const ts = combinedPresence[id];
                  return !(
                    typeof ts === 'number' && estNow - ts <= absentWindow
                  );
                }),
              );
            }

            if (isJoinFlowRef.current && msg.room.hostId === activeProf.id) {
              setRoom({ ...msg.room, presence: combinedPresence });
              return;
            }
            const existingSelf = msg.room.players.find(
              (p) => p.id === activeProf.id,
            );
            const withSelfBase: RoomState = {
              ...upsertPlayerInRoom(msg.room, {
                id: activeProf.id,
                name: activeProf.name,
                avatar: activeProf.avatar,
                isReady: existingSelf?.isReady ?? msg.room.hostId === activeProf.id,
              }),
              presence: combinedPresence,
            };
            const withSelf: RoomState =
              withSelfBase.investigation || current.investigation
                ? {
                    ...withSelfBase,
                    investigation: {
                      ...(withSelfBase.investigation ??
                        current.investigation ??
                        createInitialInvestigationProgress(
                          withSelfBase.settings.discussionMinutes,
                        )),
                      theories: mergedTheories,
                    },
                  }
                : withSelfBase;
            // Merge union of concurrent votes during active voting so server/broadcast votes aren't overwritten
            if (
              withSelf.phase === 'voting' &&
              current.phase === 'voting' &&
              withSelf.activeCase?.id === current.activeCase?.id
            ) {
              const mergedVotes = [...(withSelf.voting?.votes ?? [])];
              for (const cv of current.voting?.votes ?? []) {
                if (!mergedVotes.some((v) => v.playerId === cv.playerId)) {
                  mergedVotes.push(cv);
                }
              }
              const votedRoom: RoomState = {
                ...withSelf,
                voting: {
                  startedAt: withSelf.voting?.startedAt ?? current.voting?.startedAt ?? Date.now(),
                  votes: mergedVotes,
                  closedAt: withSelf.voting?.closedAt ?? null,
                },
              };
              setRoom((prev) =>
                prev
                  ? mergeBroadcastRoom(
                      prev,
                      votedRoom,
                      Date.now() + serverClockOffsetRef.current,
                    )
                  : votedRoom,
              );
            } else {
              setRoom((prev) =>
                prev
                  ? mergeBroadcastRoom(
                      prev,
                      withSelf,
                      Date.now() + serverClockOffsetRef.current,
                    )
                  : withSelf,
              );
            }
          }
          return;
        }

        if (msg.type === 'room:request_sync') {
          if (current.hostId === activeProf.id) {
            void transportRef.current?.send({
              type: 'room:state',
              room: current,
              senderId: activeProf.id,
            });
          }
          return;
        }

        if (msg.type === 'player:upsert') {
          setOfflinePlayerIds((prev) =>
            prev.filter((id) => id !== msg.player.id),
          );
          // Never allow external/peer player:upsert events to alter or overwrite the host's identity/name
          if (msg.player.id === current.hostId) {
            return;
          }
          const next = upsertPlayerInRoom(current, msg.player);
          setRoom(next);
          if (current.hostId === activeProf.id) {
            void transportRef.current?.send({
              type: 'room:state',
              room: next,
              senderId: activeProf.id,
            });
          }
          return;
        }

        if (msg.type === 'player:toggle_ready') {
          const next = togglePlayerReady(current, msg.playerId);
          setRoom(next);
          if (current.hostId === activeProf.id) {
            void transportRef.current?.send({
              type: 'room:state',
              room: next,
              senderId: activeProf.id,
            });
          }
          return;
        }

        if (msg.type === 'player:leave') {
          const disconnectRes = handlePeerDisconnect(
            current,
            offlineIdsRef.current,
            msg.playerId,
            msg.reason ?? 'presence',
          );
          setOfflinePlayerIds(disconnectRes.offlinePlayerIds);
          if (disconnectRes.room !== current) {
            setRoom(disconnectRes.room);
          }
        }
      };

      activeHandle = connectRoomTransport({
        code,
        localPlayerId: currentProfile.id,
        isSinglePhone: isSinglePhoneMode,
        getRoomToken: () => roomTokenRef.current,
        onTokenReceived: (token) => {
          if (!cancelled) {
            saveRoomTokenLocal(code, currentProfile.id, token);
            setRoomToken(token);
            roomTokenRef.current = token;
          }
        },
        onMessage: handleMessage,
        onStatusChange: (status, mode) => {
          setConnectionStatus(status);
          setTransportMode(mode);
          if (status === 'connected' && !isSinglePhoneMode) {
            const pNow = profileRef.current ?? currentProfile;
            queueMicrotask(() => {
              void transportRef.current?.send({
                type: 'player:upsert',
                senderId: pNow.id,
                player: {
                  id: pNow.id,
                  name: pNow.name,
                  avatar: pNow.avatar,
                  expression: 'neutral',
                  isReady: initialRoom?.hostId === pNow.id,
                },
              });
            });
          }
        },
      });

      transportRef.current = activeHandle;
    };

    void bootstrapWithTimeout(bootstrap(), BOOTSTRAP_TIMEOUT_MS).catch((err) => {
      if (cancelled) return;
      if (!roomRef.current) {
        setSyncState('hydrating');
        setBootstrapReason('network');
        setBootstrapError(
          err instanceof Error ? err.message : 'تعذر المزامنة حالياً.',
        );
        scheduleAutoRetry(true);
      }
    });

    return () => {
      cancelled = true;
      if (autoRetryTimer !== null) {
        window.clearTimeout(autoRetryTimer);
      }
      if (activeHandle) {
        void activeHandle.disconnect();
      }
      transportRef.current = null;
    };
  }, [activeProfileId, applyServerRoomState, bootstrapRetryNonce, code, needsOnboarding, validCode]);

  useEffect(() => {
    if (!room || typeof window === 'undefined') return;
    const parsed = parseRoomSimParams(window.location.search);
    if (!parsed || parsed.sim === 'bootstrap') return;
    const simToken = parsed.simTok ?? roomTokenRef.current;
    if (!simToken) {
      console.warn('[EBI RoomSim] simulation rejected: host token required');
      return;
    }
    let cancelled = false;
    void fetch('/api/rooms', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-ebi-room-token': simToken,
      },
      body: JSON.stringify({
        action: 'session',
        code: room.code,
        roomToken: simToken,
      }),
    })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as {
          role?: string;
          hostTokenValid?: boolean;
        } | null;
        if (cancelled) return;
        if (
          resolveRoomSimAccess({
            sessionStatus: res.status,
            role: json?.role,
            hostTokenValid: json?.hostTokenValid,
          })
        ) {
          setSimVerified(parsed);
          simVerifiedRef.current = parsed;
          if (parsed.sim === 'store_write') {
            setMutationNotice({
              code: 'store_write_failed',
              message: USER_MESSAGES.store_write_retry_failed,
            });
          }
        } else {
          console.warn('[EBI RoomSim] simulation rejected: host token required');
        }
      })
      .catch(() => {
        console.warn('[EBI RoomSim] simulation verification failed');
      });
    return () => {
      cancelled = true;
    };
  }, [room]);

  const broadcastRoomUpdate = useCallback(
    (nextRoom: RoomState) => {
      setRoom(nextRoom);
      roomRef.current = nextRoom;
      saveRoomSnapshotLocal(nextRoom);

      // Host persists snapshots on the server in ALL modes (including single_phone) so
      // activeCase, caseSeal, interrogation, and phase stay in sync for forensic/hints/reveal.
      if (
        profile &&
        (nextRoom.settings.mode === 'single_phone' || sessionState === 'host')
      ) {
        const token = roomTokenRef.current;
        if (token) {
          void (async () => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 3_000);
            try {
              const syncRes = await fetch('/api/rooms', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-ebi-room-token': token,
                },
                signal: controller.signal,
                body: JSON.stringify({
                  action: 'sync',
                  code: nextRoom.code,
                  room: nextRoom,
                  roomToken: token,
                }),
              });
              syncPendingRef.current = !syncRes.ok;
            } catch {
              syncPendingRef.current = true;
            } finally {
              clearTimeout(timer);
            }
            if (nextRoom.settings.mode !== 'single_phone') {
              void transportRef.current?.send({
                type: 'room:state',
                room: nextRoom,
                senderId: profile.id,
              });
            }
          })();
        } else if (nextRoom.settings.mode !== 'single_phone') {
          void transportRef.current?.send({
            type: 'room:state',
            room: nextRoom,
            senderId: profile.id,
          });
        }
      }
    },
    [profile, sessionState],
  );

  const isSinglePhone = room?.settings.mode === 'single_phone';
  const isHost = Boolean(
    room && profile && (isSinglePhone || sessionState === 'host'),
  );
  const estimatedServerNow = Date.now() + serverClockOffsetMs;

  const effectiveOfflinePlayerIds = useMemo(() => {
    if (!room || room.settings.mode === 'single_phone' || syncState === 'hydrating') {
      return [];
    }
    const nowEst = Date.now() + serverClockOffsetMs;
    const set = new Set<string>(offlinePlayerIds);
    for (const p of room.players) {
      if (p.id === profile?.id) continue;
      if (isPlayerAbsent(room, p.id, nowEst)) {
        set.add(p.id);
      }
    }
    return Array.from(set);
  }, [offlinePlayerIds, profile?.id, room, serverClockOffsetMs, syncState]);

  // 1.A.3: 10s online heartbeat + 5s local presence re-evaluation tick
  const roomMode = room?.settings.mode;
  const roomPhase = room?.phase;
  const activeRoomCode = room?.code ?? '';
  const lastHeartbeatFetchAtRef = useRef<number>(0);
  const hiddenSinceRef = useRef<number | null>(null);
  const seenSkipKeysRef = useRef<Set<string>>(new Set());
  const dismissedSkipKeysRef = useRef<Set<string>>(new Set());
  const [autoSkipBanner, setAutoSkipBanner] =
    useState<AutoSkipAnnouncement | null>(null);

  const dismissAutoSkipBanner = useCallback((key: string) => {
    dismissedSkipKeysRef.current.add(key);
    setAutoSkipBanner((cur) => (cur?.key === key ? null : cur));
  }, []);

  // Derive room-wide skip banner purely from room state (no localStorage; resets on reload).
  useEffect(() => {
    if (!room || !profile?.id) return;
    const nowEst = Date.now() + serverClockOffsetRef.current;
    const announcement = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: profile.id,
      nowEst,
    });
    if (!announcement) {
      setAutoSkipBanner(null);
      return;
    }
    if (dismissedSkipKeysRef.current.has(announcement.key)) {
      setAutoSkipBanner(null);
      return;
    }
    if (isAutoSkipSeen(announcement.key, seenSkipKeysRef.current)) {
      return;
    }

    setAutoSkipBanner(announcement);
    markAutoSkipSeen(announcement.key, seenSkipKeysRef.current);
  }, [
    room,
    room?.interrogation?.lastAutoSkip,
    room?.interrogation?.turnIndex,
    room?.interrogation?.messages.length,
    profile?.id,
  ]);

  useEffect(() => {
    if (!autoSkipBanner?.persistent || !room || !profile?.id) return;
    const holder = getRawTurnSlotPlayer(room);
    if (holder?.id === profile.id) {
      setAutoSkipBanner(null);
    }
  }, [autoSkipBanner?.persistent, room, profile?.id]);

  // Track visibilitychange + pagehide/beforeunload -> away beacon
  useEffect(() => {
    if (!activeRoomCode || !profile?.id || roomMode === 'single_phone') {
      return;
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (hiddenSinceRef.current === null) {
          hiddenSinceRef.current = Date.now();
        }
      } else {
        hiddenSinceRef.current = null;
      }
    };
    const sendAwayBeacon = () => {
      const tok = roomTokenRef.current;
      if (!tok || typeof navigator === 'undefined' || !navigator.sendBeacon) {
        return;
      }
      try {
        const blob = new Blob(
          [
            JSON.stringify({
              action: 'away',
              code: activeRoomCode,
              roomToken: tok,
            }),
          ],
          { type: 'application/json' },
        );
        navigator.sendBeacon('/api/rooms', blob);
      } catch {
        // Ignore beacon errors on unload
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', sendAwayBeacon);
    window.addEventListener('beforeunload', sendAwayBeacon);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', sendAwayBeacon);
      window.removeEventListener('beforeunload', sendAwayBeacon);
    };
  }, [activeRoomCode, profile?.id, roomMode]);

  useEffect(() => {
    if (
      !activeRoomCode ||
      !profile?.id ||
      roomMode === 'single_phone'
    ) {
      return;
    }

    let disposed = false;

    const sendHeartbeat = async () => {
      if (disposed) return;
      const tok = roomTokenRef.current;
      if (!tok) return;
      try {
        const hiddenDurationMs =
          hiddenSinceRef.current !== null
            ? Date.now() - hiddenSinceRef.current
            : 0;
        const actionName =
          roomRef.current?.phase === 'interrogation' && hiddenDurationMs === 0
            ? 'tick'
            : 'heartbeat';
        const res = await fetch('/api/rooms', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-ebi-room-token': tok,
          },
          body: JSON.stringify({
            action: actionName,
            code: activeRoomCode,
            roomToken: tok,
            ...(hiddenDurationMs > 0 ? { hiddenDurationMs } : {}),
          }),
        });
        if (!res.ok || disposed) return;
        const payload = (await res.json().catch(() => null)) as
          | (HeartbeatSnapshotPayload & {
              ok?: boolean;
              serverNow?: number;
              skipped?: boolean;
              skippedPlayer?: { id: string; name: string };
              room?: RoomState;
            })
          | null;
        if (!payload?.ok || disposed) return;

        syncServerClock(payload.serverNow);
        const nowEst = payload.serverNow ?? Date.now() + serverClockOffsetRef.current;

        if (payload.room) {
          applyServerRoomState(payload.room);
          if (payload.skipped && payload.skippedPlayer && payload.room.interrogation) {
            void transportRef.current?.send({
              type: 'turn:skipped',
              playerId: payload.skippedPlayer.id,
              playerName: payload.skippedPlayer.name,
              at: payload.room.interrogation.lastAutoSkip?.at ?? nowEst,
              turnIndex: payload.room.interrogation.turnIndex,
              reason: 'absent',
              senderId: profile?.id ?? '',
            });
          }
          return;
        }

        if (payload.presence) {
          const freshPresence = payload.presence;
          const absentWindowMs = getPresenceAbsentMs(roomRef.current?.phase);
          setOfflinePlayerIds((prev) =>
            prev.filter((id) => {
              const ts = freshPresence[id];
              return !(typeof ts === 'number' && nowEst - ts <= absentWindowMs);
            }),
          );
        }

        const currentSnap = roomRef.current;
        if (currentSnap) {
          if (
            syncPendingRef.current &&
            currentSnap.hostId === profile?.id
          ) {
            syncPendingRef.current = false;
            void fetch('/api/rooms', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-ebi-room-token': tok,
              },
              body: JSON.stringify({
                action: 'sync',
                code: currentSnap.code,
                room: currentSnap,
                roomToken: tok,
              }),
            })
              .then((r) => {
                if (!r.ok) syncPendingRef.current = true;
              })
              .catch(() => {
                syncPendingRef.current = true;
              });
          }

          const applied = applyHeartbeatSnapshot(currentSnap, payload);
          setRoom(applied.room);
          roomRef.current = applied.room;
          saveRoomSnapshotLocal(applied.room);

          const nowWall = Date.now();
          if (
            applied.needsFullFetch &&
            nowWall - lastHeartbeatFetchAtRef.current >= 4_000
          ) {
            lastHeartbeatFetchAtRef.current = nowWall;
            const freshRoom = await fetchRoomFromLocalServer(
              activeRoomCode,
              tok,
            );
            if (freshRoom && !disposed) {
              applyServerRoomState(freshRoom);
            }
          }
        }
      } catch {
        // Ignore transient network errors
      }
    };

    const hbIntervalMs =
      syncState !== 'synced'
        ? 5_000
        : roomPhase === 'interrogation'
          ? INTERROGATION_HEARTBEAT_INTERVAL_MS
          : HEARTBEAT_INTERVAL_MS;
    const hbTimer = window.setInterval(() => {
      void sendHeartbeat();
    }, hbIntervalMs);

    const uiTickTimer = window.setInterval(() => {
      setPresenceClockTick((t) => t + 1);
    }, 5_000);

    return () => {
      disposed = true;
      window.clearInterval(hbTimer);
      window.clearInterval(uiTickTimer);
    };
  }, [activeRoomCode, applyServerRoomState, profile?.avatar, profile?.id, profile?.name, roomMode, roomPhase, roomToken, syncServerClock, syncState]);

  // 1.B.2: Automatic host token upgrade when old host leaves and local player becomes room.hostId
  useEffect(() => {
    if (
      !room ||
      !profile ||
      room.settings.mode === 'single_phone' ||
      room.hostId !== profile.id ||
      !roomToken ||
      isRoomTokenMarkedHost(roomToken)
    ) {
      return;
    }

    const guardKey = `${room.code}:${roomToken}`;
    if (promotingHostTokenRef.current === guardKey) return;
    promotingHostTokenRef.current = guardKey;

    let cancelled = false;
    void fetch('/api/rooms', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-ebi-room-token': roomToken,
      },
      body: JSON.stringify({
        action: 'join',
        code: room.code,
        roomToken,
        player: {
          id: profile.id,
          name: profile.name,
          avatar: profile.avatar,
        },
      }),
    })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          roomToken?: string;
          serverNow?: number;
        } | null;
        if (cancelled || !payload?.ok || !payload.roomToken) return;
        syncServerClock(payload.serverNow);
        saveRoomTokenLocal(room.code, profile.id, payload.roomToken);
        roomTokenRef.current = payload.roomToken;
        setRoomToken(payload.roomToken);
      })
      .catch(() => {
        promotingHostTokenRef.current = null;
      });

    return () => {
      cancelled = true;
    };
  }, [profile, room, roomToken, syncServerClock]);

  const difficulty = useMemo(
    () => computeDifficultyProfile(room?.settings.suspectCount ?? 5),
    [room?.settings.suspectCount],
  );

  const handleCompleteOnboarding = (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    const clean = onboardingName.trim();
    if (clean.length < 2) return;
    const updated: LocalPlayerProfile = {
      id: profile.id,
      name: clean.slice(0, 24),
      avatar: onboardingAvatar,
    };
    saveLocalPlayerProfile(updated);
    setProfile(updated);
    setNeedsOnboarding(false);
  };

  const handleSettingsPatch = (patch: Partial<RoomSettings>) => {
    if (!room || !isHost) return;
    const next = updateRoomSettings(room, patch);
    broadcastRoomUpdate(next);
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleCopyInviteLink = async () => {
    try {
      const inviteMode = resolveInviteMode(room?.settings.mode ?? initialMode);
      const url = `${window.location.origin}/room/${code}?mode=${inviteMode}&join=1`;
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleAddLocalPlayer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!room) return;
    if (room.players.length >= MAX_ROOM_PLAYERS) {
      setLocalPlayerError(`الغرفة مكتملة (الحد الأقصى ${MAX_ROOM_PLAYERS} لاعباً).`);
      return;
    }
    const clean = newLocalName.trim();
    if (clean.length < 2) return;
    const next = addLocalPassAndPlayPlayer(room, clean, newLocalAvatar);
    broadcastRoomUpdate(next);
    setLocalPlayerError('');
    setNewLocalName('');
    setNewLocalAvatar(randomizeAvatar());
    setShowAddLocalModal(false);
  };

  const handleRemovePlayer = (playerId: string) => {
    if (!room || !isHost || playerId === room.hostId) return;
    const next = removePlayerFromRoom(room, playerId);
    broadcastRoomUpdate(next);
    const activeToken = roomTokenRef.current;
    if (activeToken) {
      void fetch('/api/rooms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': activeToken,
        },
        body: JSON.stringify({
          action: 'kick_player',
          code: room.code,
          roomToken: activeToken,
          targetPlayerId: playerId,
        }),
      }).catch(() => {});
    }
  };

  const handleToggleReady = () => {
    if (!room || !profile) return;
    const next = togglePlayerReady(room, profile.id);
    broadcastRoomUpdate(next);
    void transportRef.current?.send({
      type: 'player:toggle_ready',
      playerId: profile.id,
      senderId: profile.id,
    });
  };

  const handlePreviewRoomExpression = (expression: AvatarExpression) => {
    if (!room) return;
    const next = setAllPlayersExpression(room, expression);
    broadcastRoomUpdate(next);
  };

  const prefetchedCacheKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      !room ||
      !isHost ||
      room.phase !== 'lobby' ||
      room.settings.category === 'real_old' ||
      forceFallbackMode
    ) {
      return;
    }
    const sharedKey = buildCaseCacheKey({
      seed: room.settings.seed,
      category: room.settings.category,
      egyptianSetting: room.settings.egyptianSetting,
      suspectCount: room.settings.suspectCount,
    });
    const clientCacheKey = `${CURRENT_CASE_CACHE_PREFIX}${room.code}_${sharedKey}_ai`;
    if (prefetchedCacheKeyRef.current === clientCacheKey) return;
    if (typeof window !== 'undefined' && window.localStorage.getItem(clientCacheKey)) {
      prefetchedCacheKeyRef.current = clientCacheKey;
      return;
    }
    prefetchedCacheKeyRef.current = clientCacheKey;
    const ac = new AbortController();
    const tok = roomTokenRef.current;
    void fetch('/api/cases/generate', {
      method: 'POST',
      signal: ac.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(tok ? { 'x-ebi-room-token': tok } : {}),
      },
      body: JSON.stringify({
        roomCode: room.code,
        roomToken: tok ?? undefined,
        seed: room.settings.seed,
        category: room.settings.category,
        egyptianSetting: room.settings.egyptianSetting,
        suspectCount: room.settings.suspectCount,
        mode: room.settings.mode,
        prefetch: true,
      }),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          caseData?: ClientCaseData;
          caseSeal?: string;
        } | null;
        if (json?.ok && json.caseData && json.caseSeal && typeof window !== 'undefined') {
          try {
            window.localStorage.setItem(
              clientCacheKey,
              JSON.stringify({ caseData: json.caseData, caseSeal: json.caseSeal }),
            );
          } catch {
            // Ignore quota errors
          }
        }
      })
      .catch(() => {
        // Prefetch is best-effort
      });
    return () => ac.abort();
  }, [
    forceFallbackMode,
    isHost,
    room,
    room?.code,
    room?.phase,
    room?.settings.category,
    room?.settings.egyptianSetting,
    room?.settings.mode,
    room?.settings.seed,
    room?.settings.suspectCount,
  ]);

  const requestAndStartCase = async (options?: {
    overrideSeed?: string;
    skipReadinessCheck?: boolean;
    forceFallbackOverride?: boolean;
    bypassCache?: boolean;
  }) => {
    if (!room || !isHost) return;
    setGenerationIssue(null);
    setAiUnavailablePrompt(null);
    setLastServerMeta(null);

    const effectiveFallback =
      options?.forceFallbackOverride ?? forceFallbackMode;
    const baseSeed =
      !options?.overrideSeed && room.activeCase
        ? generateCaseSeed()
        : room.settings.seed;
    const targetSeed = options?.overrideSeed ?? baseSeed;
    let nextNonce =
      (room.caseNonce ?? 0) +
      (options?.overrideSeed || room.activeCase ? 1 : 0);
    const nextSettings: RoomSettings = {
      ...room.settings,
      seed: targetSeed,
    };

    const sharedKey = buildCaseCacheKey({
      seed: targetSeed,
      category: nextSettings.category,
      egyptianSetting: nextSettings.egyptianSetting,
      suspectCount: nextSettings.suspectCount,
      preferredHistoricalCaseId:
        nextSettings.category === 'real_old' && selectedHistoricalId
          ? selectedHistoricalId
          : undefined,
      caseNonce: nextNonce,
    });
    const clientCacheKey = `${CURRENT_CASE_CACHE_PREFIX}${room.code}_${sharedKey}_${effectiveFallback ? 'fb' : 'ai'}`;

    // Peek local cache before pre-flight readiness check
    let cachedEntry: { caseData: ClientCaseData; caseSeal: string } | null = null;
    if (
      typeof window !== 'undefined' &&
      !options?.overrideSeed &&
      !options?.bypassCache
    ) {
      try {
        const cachedRaw = window.localStorage.getItem(clientCacheKey);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw) as {
            caseData?: ClientCaseData;
            caseSeal?: string;
          };
          if (parsed.caseData && parsed.caseSeal && !parsed.caseData.solution) {
            cachedEntry = {
              caseData: {
                ...parsed.caseData,
                generationMeta: {
                  ...parsed.caseData.generationMeta,
                  cached: true,
                },
              },
              caseSeal: parsed.caseSeal,
            };
          }
        }
      } catch {
        // Ignore corrupted client cache
      }
    }

    // Never probe /api/ai/status before starting case generation — hit /api/cases/generate immediately.
    setIsGeneratingCase(true);

    try {
      let caseData: ClientCaseData | null = cachedEntry?.caseData ?? null;
      let caseSeal: string | null = cachedEntry?.caseSeal ?? null;

      if (!caseData || !caseSeal) {
        // Ensure we have a valid host roomToken before calling /api/cases/generate
        let activeToken = roomTokenRef.current;
        if (!activeToken) {
          const syncRes = await fetch('/api/rooms', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'create',
              code: room.code,
              room,
            }),
          });
          if (syncRes.ok) {
            const syncData = (await syncRes.json()) as { roomToken?: string };
            if (syncData.roomToken && profile) {
              activeToken = syncData.roomToken;
              saveRoomTokenLocal(room.code, profile.id, activeToken);
              setRoomToken(activeToken);
              roomTokenRef.current = activeToken;
            }
          } else if (syncRes.status === 409) {
            setSessionState('host_lost');
            return;
          }
        }

        const genController = new AbortController();
        const genTimer = setTimeout(() => genController.abort(), 45_000);
        let res: Response;
        try {
          res = await fetch('/api/cases/generate', {
            method: 'POST',
            signal: genController.signal,
            headers: {
              'Content-Type': 'application/json',
              ...(activeToken ? { 'x-ebi-room-token': activeToken } : {}),
            },
            body: JSON.stringify({
              roomCode: room.code,
              roomToken: activeToken,
              seed: targetSeed,
              category: nextSettings.category,
              egyptianSetting: nextSettings.egyptianSetting,
              suspectCount: nextSettings.suspectCount,
              preferredHistoricalCaseId:
                nextSettings.category === 'real_old' && selectedHistoricalId
                  ? selectedHistoricalId
                  : undefined,
              excludeCaseIds: usedCaseTemplateIdsRef.current,
              forceFallback: effectiveFallback,
              bypassCache: Boolean(options?.bypassCache),
              mode: nextSettings.mode,
            }),
          });
        } catch (fetchErr) {
          if (fetchErr instanceof Error && fetchErr.name === 'AbortError') {
            throw Object.assign(
              new Error(
                'توليد القضية خد وقت أطول من 45 ثانية. جرّب تاني، أو كمّل بقضية احتياطية.',
              ),
              { code: 'client_timeout' },
            );
          }
          throw fetchErr;
        } finally {
          clearTimeout(genTimer);
        }

        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          caseData?: ClientCaseData;
          caseSeal?: string;
          serverMeta?: CaseServerMeta;
          code?: string;
          requestId?: string;
          error?: string;
        } | null;

        if (!res.ok || !payload?.ok || !payload.caseData || !payload.caseSeal) {
          if (payload?.code === 'store_write_failed') {
            throw Object.assign(
              new Error(USER_MESSAGES.store_write_retry_failed),
              { code: 'store_write_failed', requestId: payload.requestId },
            );
          }
          if ([502, 503, 504].includes(res.status) && !payload?.code) {
            throw Object.assign(
              new Error(
                'توليد القضية خد وقت أطول من المسموح على السيرفر. جرّب تاني، أو كمّل بقضية احتياطية.',
              ),
              { code: `http_${res.status || 500}` },
            );
          }
          if (payload?.code) {
            console.warn('[EBI cases/generate] failed:', {
              code: payload.code,
              requestId: payload.requestId,
            });
            throw Object.assign(
              new Error(payload.error || 'تعذر تجهيز القضية حالياً.'),
              { code: payload.code, requestId: payload.requestId },
            );
          }
          throw Object.assign(
            new Error(
              payload?.error || 'تعذر تجهيز القضية حالياً (code: unknown).',
            ),
            { code: 'unknown' },
          );
        }

        caseData = payload.caseData;
        caseSeal = payload.caseSeal;
        setLastServerMeta(payload.serverMeta ?? null);
        if (payload.serverMeta?.rotated && payload.serverMeta.effectiveSeed) {
          nextSettings.seed = payload.serverMeta.effectiveSeed;
          nextNonce += 1;
        }
        if (typeof window !== 'undefined' && payload.serverMeta) {
          try {
            window.sessionStorage.setItem(
              `ebi_casegen_meta_${room.code}_${caseData.id}`,
              JSON.stringify(payload.serverMeta),
            );
          } catch {
            // Ignore storage limits
          }
        }

        const tplMatch = caseData.id.match(/^(FB-[A-Z]+-\d+)/);
        const tplId =
          caseData.historicalMeta?.sourceCaseId ?? tplMatch?.[1] ?? null;
        if (tplId) {
          usedCaseTemplateIdsRef.current = [
            ...usedCaseTemplateIdsRef.current,
            tplId,
          ].slice(-120);
          if (typeof window !== 'undefined') {
            try {
              window.sessionStorage.setItem(
                `ebi_used_cases_v1_${room.code}`,
                JSON.stringify(usedCaseTemplateIdsRef.current),
              );
            } catch {
              // Ignore storage limits
            }
          }
        }

        if (typeof window !== 'undefined') {
          try {
            const safeCachedCase = sanitizeCaseForClient(caseData);
            window.localStorage.setItem(
              clientCacheKey,
              JSON.stringify({ caseData: safeCachedCase, caseSeal }),
            );
          } catch {
            // Ignore storage limits
          }
        }
      }

      const nextRoom: RoomState = {
        ...setAllPlayersExpression(room, 'confident'),
        settings: nextSettings,
        caseNonce: nextNonce,
        phase: 'case_briefing',
        activeCase: caseData,
        caseSeal,
        revealToken: null,
        interrogation:
          nextSettings.mode === 'duel'
            ? null
            : createInitialInterrogationState(
                caseData.suspects.map((s) => s.id),
                room.players.map((p) => p.id),
              ),
        investigation: createInitialInvestigationProgress(
          nextSettings.discussionMinutes,
        ),
        updatedAt: Date.now(),
      };
      broadcastRoomUpdate(nextRoom);
    } catch (err) {
      const errObj = err as Error & { code?: string; requestId?: string };
      setGenerationIssue({
        message:
          err instanceof Error ? err.message : 'حصل خطأ أثناء توليد القضية.',
        ...(errObj?.code ? { code: errObj.code } : {}),
        ...(errObj?.requestId ? { requestId: errObj.requestId } : {}),
      });
    } finally {
      setIsGeneratingCase(false);
    }
  };

  const handleRegenerateNewSeed = () => {
    const freshSeed = generateCaseSeed();
    void requestAndStartCase({ overrideSeed: freshSeed, bypassCache: true });
  };

  const handleStartInterrogation = async () => {
    const current = roomRef.current;
    if (!current || !current.activeCase || !isHost) return;
    if (current.settings.mode === 'duel') {
      const tok = roomTokenRef.current;
      if (!tok) return;
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': tok,
        },
        body: JSON.stringify({
          action: 'duel_start',
          code: current.code,
          roomToken: tok,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        room?: RoomState;
      } | null;
      if (res.ok && data?.ok && data.room) {
        broadcastRoomUpdate(data.room);
      }
      return;
    }
    const activeToken = roomTokenRef.current;
    let rosterPlayers = current.players;
    if (activeToken && current.settings.mode !== 'single_phone') {
      const serverRoom = await fetchRoomFromLocalServer(current.code, activeToken);
      if (serverRoom && serverRoom.players.length > 0) {
        rosterPlayers = serverRoom.players;
      } else {
        const snapPlayers = loadRoomSnapshotEnvelopeLocal(current.code)?.room.players ?? [];
        const byId = new Map(rosterPlayers.map((p) => [p.id, p]));
        for (const sp of snapPlayers) {
          if (!byId.has(sp.id)) byId.set(sp.id, sp);
        }
        rosterPlayers = Array.from(byId.values());
      }
    }

    const existingInt = current.interrogation;
    const preOrderLen = existingInt?.turnOrder?.length ?? 0;
    if (existingInt && rosterPlayers.length !== preOrderLen) {
      console.warn(
        '[EBI start] roster mismatch',
        JSON.stringify({
          room: current.code,
          players: rosterPlayers.length,
          turnOrder: preOrderLen,
          playerIds: rosterPlayers.map((p) => p.id),
          turnOrderIds: existingInt.turnOrder,
        }),
      );
    }

    const baseInt =
      existingInt ??
      createInitialInterrogationState(
        current.activeCase.suspects.map((s) => s.id),
        rosterPlayers.map((p) => p.id),
      );
    const nextPreReconcile: RoomState = {
      ...current,
      players: rosterPlayers,
      phase: 'interrogation',
      interrogation: baseInt,
      updatedAt: Date.now(),
    };
    const reconciled = reconcileInterrogationRoster(nextPreReconcile);
    const next = reconciled.room;
    console.info(
      '[EBI start]',
      JSON.stringify({
        room: current.code,
        players: next.players.length,
        turnOrder: next.interrogation?.turnOrder?.length ?? 0,
        added: reconciled.addedIds,
        budget: next.interrogation?.questionBudget ?? 0,
      }),
    );

    setRoom(next);
    roomRef.current = next;
    saveRoomSnapshotLocal(next);

    if (activeToken) {
      const adv = await advancePhaseOnServer({
        code: current.code,
        phase: 'interrogation',
        room: next,
        token: activeToken,
      });
      syncServerClock(adv.serverNow);
      if (!adv.ok || !adv.room) {
        setRoom(current);
        roomRef.current = current;
        saveRoomSnapshotLocal(current);
        setGenerationIssue({
          message: adv.errorMessage || 'تعذر مزامنة بدء الاستجواب مع السيرفر.',
          code: 'phase_sync_failed',
        });
        return;
      }
      handleSyncServerRoom(adv.room);
      if (current.settings.mode !== 'single_phone' && profile) {
        void transportRef.current?.send({
          type: 'room:state',
          room: adv.room,
          senderId: profile.id,
        });
      }
      return;
    }

    broadcastRoomUpdate(next);
  };

  const handleSyncServerRoom = applyServerRoomState;

  const handleRecordExchange = async (exchange: {
    playerId: string;
    playerName: string;
    playerAvatar: AvatarConfig;
    suspectId: string;
    suspectName: string;
    question: string;
    answer: string;
    suspectExpression: AvatarExpression;
    mode: InterrogationReplyMode;
    expectedTurnIndex?: number;
    contradictionId?: string;
  }) => {
    const current = roomRef.current;
    if (!current) return;

    try {
      await mutateRoom(
        'record_exchange',
        {
          expectedTurnIndex: exchange.expectedTurnIndex,
          exchange,
        },
        { timeoutMs: RECORD_EXCHANGE_TIMEOUT_MS },
      );
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (
        current.settings.mode === 'single_phone' &&
        (code === 'network' || code === 'timeout')
      ) {
        const localNext = recordInterrogationExchange(current, exchange);
        setRoom(localNext);
        roomRef.current = localNext;
        saveRoomSnapshotLocal(localNext);
        syncPendingRef.current = true;
        return;
      }
      throw err;
    }
  };

  const handleSkipTurn = async () => {
    const current = roomRef.current;
    if (!current) return;

    if (current.settings.mode === 'single_phone') {
      if (!isHost) return;
      broadcastRoomUpdate(skipInterrogationTurn(current));
      return;
    }

    const nowEst = Date.now() + serverClockOffsetRef.current;
    const rawSlotHolder =
      getRawTurnSlotPlayer(current) ?? getCurrentTurnPlayer(current, nowEst);
    if (
      rawSlotHolder &&
      rawSlotHolder.id !== profileRef.current?.id &&
      getHolderPresence(current, rawSlotHolder.id, nowEst).state === 'present'
    ) {
      setMutationNotice({
        code: 'holder_present',
        message: 'صاحب الدور موجود — مفيش تخطي',
      });
      return;
    }
    const holderAbsent = Boolean(
      rawSlotHolder && isPlayerAbsent(current, rawSlotHolder.id, nowEst),
    );
    if (!isHost && !holderAbsent && rawSlotHolder?.id !== profileRef.current?.id) return;

    const serverRoom = await mutateRoom('skip_turn', {});
    const activeProf = profileRef.current;
    if (activeProf && serverRoom.interrogation?.lastAutoSkip) {
      void transportRef.current?.send({
        type: 'turn:skipped',
        playerId: serverRoom.interrogation.lastAutoSkip.playerId,
        playerName: serverRoom.interrogation.lastAutoSkip.playerName,
        at: serverRoom.interrogation.lastAutoSkip.at,
        turnIndex:
          serverRoom.interrogation.lastAutoSkip.turnIndex ??
          serverRoom.interrogation.turnIndex,
        reason: 'manual',
        senderId: activeProf.id,
      });
    }
  };

  const handleExtendInterrogation = async () => {
    const current = roomRef.current;
    if (!current || !isHost) return;

    if (current.settings.mode === 'single_phone') {
      broadcastRoomUpdate(extendInterrogationBudget(current, 2, 2));
      return;
    }

    await mutateRoom('extend_interrogation', {});
  };

  const handleRequestForensic = async (
    testId: string,
  ): Promise<void> => {
    const current = roomRef.current;
    if (!current) return;
    if (
      current.settings.mode !== 'single_phone' &&
      !roomTokenRef.current
    ) {
      throw Object.assign(
        new Error('تعذر التحقق من جلسة اللاعب لطلب الفحص.'),
        { code: 'unauthorized' },
      );
    }

    await mutateRoom('forensic_request', {
      testId,
      caseId: current.activeCase?.id,
      caseSeal: current.caseSeal,
      ...(current.settings.mode === 'single_phone' && isHost
        ? { clientRoom: current }
        : {}),
    });
  };

  const handleViewBriefingFromInterrogation = () => {
    if (!room || !isHost) return;
    const next: RoomState = {
      ...room,
      phase: 'case_briefing',
      updatedAt: Date.now(),
    };
    broadcastRoomUpdate(next);
  };

  const handleUnlockNextClueRound = () => {
    if (!room || !isHost) return;
    const nextRoom = unlockNextClueRound(room);
    if (room.settings.mode === 'single_phone') {
      broadcastRoomUpdate(nextRoom);
      return;
    }
    void mutateRoom('sync', { room: nextRoom }).catch(() => {
      // mutationNotice is already set by mutateRoom
    });
  };

  const handleHintConfirmed = (hint: HintRecord, serverRoom?: RoomState) => {
    if (!room) return;
    if (serverRoom && room.settings.mode !== 'single_phone') {
      handleSyncServerRoom(serverRoom);
      const activeProf = profileRef.current;
      if (activeProf && serverRoom.hostId === activeProf.id) {
        void transportRef.current?.send({
          type: 'room:state',
          room: serverRoom,
          senderId: activeProf.id,
        });
      }
      return;
    }
    broadcastRoomUpdate(applyConfirmedHintToRoom(room, hint));
  };

  const handleEnterDiscussion = () => {
    if (!room || !isHost) return;
    broadcastRoomUpdate(startDiscussionPhase(room));
  };

  const handleSubmitTheory = (payload: {
    playerId: string;
    playerName: string;
    playerAvatar: AvatarConfig;
    suspectedId?: string;
    suspectedName?: string;
    theoryText: string;
  }) => {
    if (!room) return;
    const now = Date.now();
    const theoryId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : generateId('th');
    const entry = {
      id: theoryId,
      playerId: payload.playerId,
      playerName: payload.playerName,
      playerAvatar: payload.playerAvatar,
      suspectedId: payload.suspectedId,
      suspectedName: payload.suspectedName,
      theoryText: payload.theoryText.trim().slice(0, 400),
      timestamp: now,
      updatedAt: now,
    };

    if (room.settings.mode === 'single_phone') {
      broadcastRoomUpdate(appendPlayerTheory(room, entry, now));
      return;
    }

    setRoom((prev) => (prev ? appendPlayerTheory(prev, entry, now) : prev));
    if (profile) {
      void transportRef.current?.send({
        type: 'theory:append',
        theory: entry,
        senderId: profile.id,
      });
    }

    const activeToken = roomTokenRef.current;
    if (activeToken) {
      void fetch('/api/rooms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': activeToken,
        },
        body: JSON.stringify({
          action: 'append_theory',
          code: room.code,
          roomToken: activeToken,
          theory: entry,
        }),
      })
        .then(async (res) => {
          if (!res.ok) return;
          const data = (await res.json()) as { ok?: boolean; room?: RoomState };
          if (data.ok && data.room?.investigation) {
            const serverTheories = data.room.investigation.theories ?? [];
            setRoom((prev) => {
              if (!prev) return data.room ?? prev;
              const prevInv =
                prev.investigation ??
                createInitialInvestigationProgress(prev.settings.discussionMinutes);
              return {
                ...prev,
                investigation: {
                  ...prevInv,
                  theories: mergeTheoriesById(prevInv.theories, serverTheories),
                },
              };
            });
          }
        })
        .catch(() => {});
    }
  };

  const handleAdjustDiscussionTime = (deltaSeconds: number) => {
    if (!room || !isHost) return;
    broadcastRoomUpdate(adjustDiscussionDuration(room, deltaSeconds));
  };

  const handleReturnToInterrogation = () => {
    if (!room || !isHost) return;
    broadcastRoomUpdate({
      ...room,
      phase: 'interrogation',
      updatedAt: Date.now(),
    });
  };

  const handleStartVoting = async () => {
    if (!room || !isHost) return;
    setRevealError('');
    setVoteError('');
    const prevRoom = room;
    const votingRoom = startVotingPhase(room);

    if (room.settings.mode === 'single_phone') {
      broadcastRoomUpdate(votingRoom);
      return;
    }

    const activeToken = roomTokenRef.current;
    if (!activeToken) {
      setRevealError('جلسة المضيف غير مكتملة لبدء التصويت.');
      return;
    }

    setRoom(votingRoom);
    roomRef.current = votingRoom;
    const result = await submitStartVotingToServer({
      code: room.code,
      votingRoom,
      token: activeToken,
    });
    syncServerClock(result.serverNow);
    if (!result.ok || !result.room) {
      // Rollback optimistic transition if server rejected start_voting
      setRoom(prevRoom);
      roomRef.current = prevRoom;
      saveRoomSnapshotLocal(prevRoom);
      setRevealError(result.errorMessage || 'تعذر بدء التصويت على السيرفر.');
      return;
    }

    handleSyncServerRoom(result.room);
    if (profile) {
      void transportRef.current?.send({
        type: 'room:state',
        room: result.room,
        senderId: profile.id,
      });
    }
  };

  const handleCastVote = async (payload: {
    playerId: string;
    playerName: string;
    suspectId: string;
    suspectName: string;
    reactionMs?: number;
  }): Promise<boolean> => {
    if (!room) return false;

    // Single-phone local pass-and-play without server requirement
    if (room.settings.mode === 'single_phone') {
      const next = castPlayerVote(room, payload);
      broadcastRoomUpdate(next);
      return true;
    }

    setIsSubmittingVote(true);
    setVoteError('');

    try {
      let activeToken = roomTokenRef.current;
      if (!activeToken && profile) {
        const joinRes = await fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'join',
            code: room.code,
            player: {
              id: profile.id,
              name: profile.name,
              avatar: profile.avatar,
              isReady: room.hostId === profile.id,
            },
          }),
        });
        if (joinRes.ok) {
          const joinData = (await joinRes.json().catch(() => null)) as {
            roomToken?: string;
          } | null;
          if (joinData?.roomToken) {
            activeToken = joinData.roomToken;
            saveRoomTokenLocal(room.code, profile.id, activeToken);
            setRoomToken(activeToken);
            roomTokenRef.current = activeToken;
          }
        }
      }

      if (!activeToken) {
        setVoteError('تعذر التحقق من جلسة اللاعب للتصويت. جرّب إعادة المحاولة أو حدّث الصفحة.');
        return false;
      }

      let res = await fetch('/api/rooms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': activeToken,
        },
        body: JSON.stringify({
          action: 'cast_vote',
          code: room.code,
          roomToken: activeToken,
          playerId: payload.playerId,
          voterName: payload.playerName,
          suspectId: payload.suspectId,
          reactionMs: payload.reactionMs,
          caseId: room.activeCase?.id,
          caseSeal: room.caseSeal,
          blockedVoterIds: room.investigation?.blockedVoterIds ?? [],
        }),
      });

      if (res.status === 400 && isHost) {
        const startRes = await fetch('/api/rooms', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-ebi-room-token': activeToken,
          },
          body: JSON.stringify({
            action: 'start_voting',
            code: room.code,
            roomToken: activeToken,
            room: room.phase === 'voting' ? room : startVotingPhase(room),
          }),
        });
        if (startRes.ok) {
          res = await fetch('/api/rooms', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-ebi-room-token': activeToken,
            },
            body: JSON.stringify({
              action: 'cast_vote',
              code: room.code,
              roomToken: activeToken,
              playerId: payload.playerId,
              voterName: payload.playerName,
              suspectId: payload.suspectId,
              reactionMs: payload.reactionMs,
              caseId: room.activeCase?.id,
              caseSeal: room.caseSeal,
              blockedVoterIds: room.investigation?.blockedVoterIds ?? [],
            }),
          });
        }
      }

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        room?: RoomState | null;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        setVoteError(
          data?.error || 'تعذر تسجيل صوتك في السيرفر. تأكد من الاتصال وجرب تاني.',
        );
        return false;
      }

      // Only update UI & broadcast AFTER server confirmed 200 OK
      const latestRoom = roomRef.current ?? room;
      const localVoted = castPlayerVote(latestRoom, payload);
      const serverVotes = data.room?.voting?.votes ?? [];

      const confirmedRoom: RoomState = {
        ...localVoted,
        voting: {
          startedAt:
            data.room?.voting?.startedAt ??
            localVoted.voting?.startedAt ??
            Date.now(),
          votes:
            serverVotes.length > 0
              ? serverVotes
              : (localVoted.voting?.votes ?? []),
          closedAt: data.room?.voting?.closedAt ?? null,
        },
        updatedAt: Date.now(),
      };
      applyServerRoomState(confirmedRoom);
      if (profile && confirmedRoom.settings.mode === 'online') {
        void transportRef.current?.send({
          type: 'room:state',
          room: confirmedRoom,
          senderId: profile.id,
        });
      }
      return true;
    } catch {
      setVoteError('انقطع الاتصال بالسيرفر أثناء التصويت. اضغط إعادة المحاولة.');
      return false;
    } finally {
      setIsSubmittingVote(false);
    }
  };

  const handleCloseVotingAndReveal = async () => {
    if (!room || !room.activeCase || !isHost || isClosingVoting) return;
    setIsClosingVoting(true);
    setRevealError('');

    try {
      const activeToken = roomTokenRef.current;
      let latestRoom = room;
      if (room.settings.mode !== 'single_phone' && activeToken) {
        const refreshed = await fetchRoomFromLocalServer(room.code, activeToken);
        if (refreshed) {
          latestRoom = refreshed;
          handleSyncServerRoom(refreshed);
        }
      }
      const blocked = latestRoom.investigation?.blockedVoterIds ?? [];
      const eligibleVotersCount = latestRoom.players.filter(
        (p) => !blocked.includes(p.id),
      ).length;
      const votesCount = latestRoom.voting?.votes.length ?? 0;

      const closeRes = await fetch('/api/rooms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(activeToken ? { 'x-ebi-room-token': activeToken } : {}),
        },
        body: JSON.stringify({
          action: 'close_voting',
          code: latestRoom.code,
          roomToken: activeToken,
          caseId: (latestRoom.activeCase ?? room.activeCase).id,
          votesCount,
          eligibleVotersCount,
        }),
      });
      const closePayload = (await closeRes.json()) as {
        ok?: boolean;
        revealToken?: string;
        votes?: RoomState['voting'] extends infer V
          ? V extends { votes: infer L }
            ? L
            : never
          : never;
        error?: string;
      };
      if (!closeRes.ok || !closePayload.ok || !closePayload.revealToken) {
        if (closeRes.status === 409 && activeToken) {
          const synced = await fetchRoomFromLocalServer(room.code, activeToken);
          if (synced) handleSyncServerRoom(synced);
        }
        throw new Error(closePayload.error || 'تعذر قفل التصويت حالياً.');
      }

      const revealRes = await fetch('/api/cases/reveal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(activeToken ? { 'x-ebi-room-token': activeToken } : {}),
        },
        body: JSON.stringify({
          roomCode: room.code,
          roomToken: activeToken,
          revealToken: closePayload.revealToken,
          caseId: room.activeCase.id,
          caseSeal: room.caseSeal,
        }),
      });
      const revealPayload = (await revealRes.json()) as {
        ok?: boolean;
        reveal?: CaseRevealPayload;
        error?: string;
      };
      if (!revealRes.ok || !revealPayload.ok || !revealPayload.reveal) {
        throw new Error(revealPayload.error || 'تعذر فتح ملف الكشف النهائي.');
      }

      const revealedCase = mergeRevealIntoCase(
        room.activeCase,
        revealPayload.reveal,
      );
      const mergedFinalVotes = [...(room.voting?.votes ?? [])];
      for (const sv of closePayload.votes ?? []) {
        if (!mergedFinalVotes.some((v) => v.playerId === sv.playerId)) {
          mergedFinalVotes.push(sv);
        }
      }
      const roomWithSolution: RoomState = {
        ...room,
        activeCase: revealedCase as unknown as ClientCaseData,
        revealToken: closePayload.revealToken,
        voting: room.voting
          ? {
              ...room.voting,
              votes: mergedFinalVotes,
            }
          : {
              startedAt: Date.now(),
              votes: mergedFinalVotes,
              closedAt: Date.now(),
            },
      };
      broadcastRoomUpdate(closeVotingAndStartReveal(roomWithSolution));
    } catch (err) {
      setRevealError(
        err instanceof Error ? err.message : 'حصل خطأ أثناء فتح كشف الحل.',
      );
    } finally {
      setIsClosingVoting(false);
    }
  };

  const handleChangeRevealStep = (step: RevealStep) => {
    if (!room || !isHost) return;
    broadcastRoomUpdate(setRevealStep(room, step));
  };

  const handlePlayNewCase = () => {
    if (!room || !isHost) return;
    const next: RoomState = {
      ...setAllPlayersExpression(room, 'neutral'),
      settings: {
        ...room.settings,
        seed: generateCaseSeed(),
      },
      caseNonce: (room.caseNonce ?? 0) + 1,
      phase: 'lobby',
      activeCase: null,
      caseSeal: null,
      revealToken: null,
      interrogation: null,
      investigation: null,
      voting: null,
      revealStep: 1,
      updatedAt: Date.now(),
    };
    broadcastRoomUpdate(next);
  };

  const handleReplaySameSeed = () => {
    if (!room || !isHost) return;
    const next: RoomState = {
      ...setAllPlayersExpression(room, 'neutral'),
      phase: 'lobby',
      activeCase: null,
      caseSeal: null,
      revealToken: null,
      interrogation: null,
      investigation: null,
      voting: null,
      revealStep: 1,
      updatedAt: Date.now(),
    };
    broadcastRoomUpdate(next);
  };

  const handleBackToLobby = () => {
    if (!room || !isHost) return;
    const next: RoomState = {
      ...setAllPlayersExpression(room, 'neutral'),
      phase: 'lobby',
      updatedAt: Date.now(),
    };
    broadcastRoomUpdate(next);
  };

  if (!validCode) {
    return (
      <main className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center px-4 text-center">
        <div className="rounded-3xl border border-red-500/30 bg-slate-900/80 p-8">
          <h1 className="mb-2 text-2xl font-black text-red-300">
            كود الغرفة غير صحيح
          </h1>
          <p className="mb-6 text-sm text-slate-300">
            كود الغرفة في <span className="font-mono text-amber-400">EBI</span>{' '}
            لازم يكون من 6 حروف إنجليزية (مثال: KMPWRT).
          </p>
          <Link
            href="/"
            className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-black text-slate-950"
          >
            الرجوع للصفحة الرئيسية
          </Link>
        </div>
      </main>
    );
  }

  if (needsOnboarding) {
    return (
      <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-4 py-8">
        <div className="mb-6 flex items-center justify-between">
          <EbiLogo compact />
          <span className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-1 font-mono text-sm font-bold text-amber-300">
            غرفة {code}
          </span>
        </div>

        <form
          onSubmit={handleCompleteOnboarding}
          className="space-y-5 rounded-3xl border border-amber-500/25 bg-slate-900/85 p-6 shadow-2xl"
        >
          <div>
            <h1 className="text-xl font-black text-white">
              سجّل اسمك وظبّط أفاتارك قبل دخول الغرفة
            </h1>
            <p className="mt-1 text-xs text-slate-400">
              بيتحفظ على جهازك عشان يظهر جنب اسمك في التحقيق والنقاش والتصويت.
            </p>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-bold text-slate-300">
              اسم المحقق
            </label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={24}
              value={onboardingName}
              onChange={(e) => setOnboardingName(e.target.value)}
              placeholder="اكتب اسمك هنا..."
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-sm font-semibold text-white focus:border-amber-400 focus:outline-none"
            />
          </div>

          <AvatarBuilder value={onboardingAvatar} onChange={setOnboardingAvatar} />

          <button
            type="submit"
            className="w-full rounded-2xl bg-amber-500 py-3.5 text-base font-black text-slate-950 transition hover:bg-amber-400"
          >
            ادخل غرفة {code}
          </button>
        </form>
      </main>
    );
  }

  if (sessionState === 'host_lost' && profile) {
    const handleCreateFreshRoomFromLost = async () => {
      setIsRecoveringHost(true);
      setHostRecoveryError('');
      try {
        const newCode = generateRoomCode();
        const modeToUse: RoomMode =
          room?.settings.mode === 'duel' ? 'duel' : 'online';
        const freshRoom = createInitialRoomState({
          code: newCode,
          mode: modeToUse,
          hostPlayer: {
            id: profile.id,
            name: profile.name,
            avatar: profile.avatar,
          },
        });
        if (room?.settings) {
          freshRoom.settings = {
            ...room.settings,
            mode: modeToUse,
            seed: generateCaseSeed(),
          };
        }
        const res = await fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'create',
            code: newCode,
            room: freshRoom,
          }),
        });
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          roomToken?: string;
          error?: string;
        } | null;
        if (!res.ok || !json?.ok || !json.roomToken) {
          setHostRecoveryError(json?.error || 'تعذر إنشاء غرفة جديدة.');
          return;
        }
        saveRoomTokenLocal(newCode, profile.id, json.roomToken);
        router.push(`/room/${newCode}?mode=${modeToUse}`);
      } catch {
        setHostRecoveryError('تعذر الاتصال بالسيرفر لإنشاء غرفة جديدة.');
      } finally {
        setIsRecoveringHost(false);
      }
    };

    const handleJoinAsGuestFromLost = async () => {
      setIsRecoveringHost(true);
      setHostRecoveryError('');
      try {
        const guestId = profile.id.endsWith('-g')
          ? `${profile.id}2`
          : `${profile.id}-g`;
        const guestProfile: LocalPlayerProfile = {
          ...profile,
          id: guestId,
        };
        const res = await fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'join',
            code,
            player: {
              id: guestProfile.id,
              name: guestProfile.name,
              avatar: guestProfile.avatar,
              isReady: false,
            },
          }),
        });
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          room?: RoomState;
          roomToken?: string;
          error?: string;
        } | null;
        if (!res.ok || !json?.ok || !json.room || !json.roomToken) {
          setHostRecoveryError(json?.error || 'تعذر الدخول كضيف.');
          return;
        }
        saveLocalPlayerProfile(guestProfile);
        setProfile(guestProfile);
        profileRef.current = guestProfile;
        saveRoomTokenLocal(code, guestProfile.id, json.roomToken);
        setRoomToken(json.roomToken);
        roomTokenRef.current = json.roomToken;
        setSessionState('guest');
        setIsStaleSnapshot(false);
        applyServerRoomState(json.room);
      } catch {
        setHostRecoveryError('تعذر الاتصال بالسيرفر للدخول كضيف.');
      } finally {
        setIsRecoveringHost(false);
      }
    };

    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 text-center">
        <div
          role="alert"
          data-testid="host-token-lost-screen"
          className="w-full space-y-4 rounded-3xl border border-amber-500/40 bg-slate-900/95 p-6 shadow-2xl"
        >
          <h1 className="text-lg font-black text-amber-300">
            جلسة المضيف مفقودة
          </h1>
          <p className="text-sm leading-relaxed text-slate-200">
            {HOST_TOKEN_LOST_MESSAGE_AR}
          </p>
          <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2">
            <span className="font-mono text-sm font-black text-amber-300">
              {code}
            </span>
            <button
              type="button"
              onClick={() => {
                try {
                  void navigator.clipboard?.writeText(code);
                  setCopiedSupportInfo(true);
                  setTimeout(() => setCopiedSupportInfo(false), 1500);
                } catch {
                  // Ignore clipboard errors
                }
              }}
              className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-bold text-slate-200 hover:border-amber-400/50"
            >
              {copiedSupportInfo ? 'اتنسخ' : 'نسخ الكود'}
            </button>
          </div>
          {hostRecoveryError && (
            <p className="text-xs font-bold text-red-300">{hostRecoveryError}</p>
          )}
          <div className="flex flex-col gap-2 pt-1">
            <button
              type="button"
              disabled={isRecoveringHost}
              onClick={() => void handleCreateFreshRoomFromLost()}
              className="w-full rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-black text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              افتح غرفة جديدة
            </button>
            <button
              type="button"
              disabled={isRecoveringHost}
              onClick={() => void handleJoinAsGuestFromLost()}
              className="w-full rounded-xl border border-slate-600 bg-slate-800 px-4 py-2.5 text-sm font-bold text-slate-100 hover:bg-slate-700 disabled:opacity-50"
            >
              ادخل كضيف
            </button>
            <Link
              href="/"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-bold text-slate-300 hover:bg-slate-800"
            >
              الرجوع للرئيسية
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (!room || !profile) {
    const savedEnvelope =
      typeof window !== 'undefined' && validCode
        ? loadRoomSnapshotEnvelopeLocal(code)
        : null;
    const savedLocal =
      savedEnvelope &&
      isSnapshotTrustworthy({
        savedAt: savedEnvelope.savedAt,
        phase: savedEnvelope.room.phase,
        now: Date.now() + serverClockOffsetRef.current,
      })
        ? savedEnvelope.room
        : null;
    const retriesLeft = Math.max(
      0,
      BOOTSTRAP_RETRY_BACKOFFS_MS.length - bootstrapAttempt,
    );
    const terminal = resolveBootstrapTerminalState({
      hasRoom: Boolean(room),
      retriesLeft,
      joinFailed: joinPhase === 'failed',
      hostLost: false,
      attemptCount: bootstrapAttempt,
    });
    if (bootstrapError || terminal === 'blocked') {
      const displayAttempt =
        bootstrapAttempt > 0
          ? bootstrapAttempt
          : terminal === 'blocked'
            ? BOOTSTRAP_RETRY_BACKOFFS_MS.length
            : 1;
      return (
        <BootstrapBlockedCard
          code={code}
          reason={bootstrapReason}
          errorMessage={bootstrapError}
          supportLine={bootstrapSupportLine}
          attempt={displayAttempt}
          terminal={terminal}
          hasSavedSnapshot={Boolean(savedLocal && profile)}
          copiedCode={copiedSupportInfo}
          simulated={simVerified?.sim === 'bootstrap'}
          onRetry={() => {
            bootstrapAutoRetryCountRef.current = 0;
            setBootstrapAttempt(0);
            setBootstrapError('');
            setBootstrapSupportLine(undefined);
            setJoinPhase('idle');
            setBootstrapRetryNonce((n) => n + 1);
          }}
          onUseSavedSnapshot={
            savedLocal && profile
              ? () => {
                  setBootstrapError('');
                  setBootstrapSupportLine(undefined);
                  setJoinPhase('idle');
                  setRoom(savedLocal);
                  roomRef.current = savedLocal;
                }
              : undefined
          }
          onEnterCode={() => router.push(`/?join=${encodeURIComponent(code)}`)}
          onCopyCode={() => {
            try {
              void navigator.clipboard?.writeText(code);
              setCopiedSupportInfo(true);
              setTimeout(() => setCopiedSupportInfo(false), 1500);
            } catch {
              // Ignore clipboard fallback
            }
          }}
        />
      );
    }
    const loadingFailure = describeBootstrapFailure({ reason: bootstrapReason });
    return (
      <main className="flex min-h-screen items-center justify-center">
        <div className="flex items-center gap-3 text-sm font-bold text-amber-300">
          <RefreshCw className="h-5 w-5 animate-spin" />
          <span>
            {terminal === 'retrying' && loadingFailure.autoRetry
              ? `جاري تجهيز ملف الغرفة... (محاولة ${bootstrapAttempt} من ${BOOTSTRAP_RETRY_BACKOFFS_MS.length})`
              : 'جاري تجهيز ملف الغرفة...'}
          </span>
        </div>
      </main>
    );
  }

  const currentCategoryInfo = CASE_CATEGORY_OPTIONS.find(
    (c) => c.id === room.settings.category,
  );

  const renderPhase = resolveRenderPhase(room);

  return (
    <main className="mx-auto min-h-screen max-w-6xl px-4 py-5 sm:px-6 sm:py-8">
      {/* Top Bar */}
      <header className="ebi-card mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/90 px-4 py-3 backdrop-blur">
        <div className="flex items-center gap-4">
          <Link href="/" className="transition hover:opacity-85">
            <EbiLogo compact />
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Connection Pill */}
          <div className="flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-xs">
            {transportMode === 'single_device' ? (
              <>
                <Smartphone className="h-3.5 w-3.5 text-amber-400" />
                <span className="text-amber-200">وضع موبايل واحد</span>
              </>
            ) : transportMode === 'supabase' ? (
              <>
                {connectionStatus === 'connected' ? (
                  <Wifi className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5 text-red-400" />
                )}
                <span className="text-slate-200">
                  {connectionStatus === 'connected'
                    ? 'متصل مباشر'
                    : 'جاري الاتصال...'}
                </span>
              </>
            ) : (
              <>
                <Wifi className="h-3.5 w-3.5 text-sky-400" />
                <span className="text-sky-200">مزامنة محلية مباشرة</span>
              </>
            )}
          </div>

          {autoSkipBanner && (
            <div
              role="status"
              data-testid="autoskip-header-banner"
              className="flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-1 text-xs font-bold text-amber-200"
            >
              <span>{autoSkipBanner.text}</span>
              <button
                type="button"
                aria-label="إغلاق إشعار التخطي"
                onClick={() => dismissAutoSkipBanner(autoSkipBanner.key)}
                className="text-amber-300 hover:text-amber-100 underline shrink-0"
              >
                ×
              </button>
            </div>
          )}
          {isSinglePhone && room.phase === 'interrogation' && (
            <div className="rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-300">
              الوضع ده مش فيه تخطي تلقائي
            </div>
          )}

          {/* Room Code Pill */}
          <button
            type="button"
            onClick={handleCopyCode}
            className="flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25"
            title="نسخ كود الغرفة"
          >
            <span>الكود:</span>
            <span dir="ltr" className="font-mono text-sm font-black tracking-widest text-amber-300">
              {room.code}
            </span>
            {copiedCode ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>

          {!isSinglePhone && (
            <button
              type="button"
              onClick={handleCopyInviteLink}
              className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-amber-400/40"
            >
              {copiedLink ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span>اتنسخ الرابط</span>
                </>
              ) : (
                <>
                  <Share2 className="h-3.5 w-3.5 text-amber-400" />
                  <span>رابط الدعوة</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              const activeProf = profileRef.current;
              const activeRoom = roomRef.current;
              const activeTok = roomTokenRef.current;
              if (activeProf && activeRoom && activeRoom.settings.mode !== 'single_phone') {
                if (activeTok) {
                  void fetch('/api/rooms', {
                    method: 'POST',
                    keepalive: true,
                    headers: {
                      'Content-Type': 'application/json',
                      'x-ebi-room-token': activeTok,
                    },
                    body: JSON.stringify({
                      action: 'leave',
                      code: activeRoom.code,
                      roomToken: activeTok,
                      playerId: activeProf.id,
                    }),
                  }).catch(() => {});
                }
                if (transportRef.current) {
                  void transportRef.current.send({
                    type: 'player:leave',
                    playerId: activeProf.id,
                    senderId: activeProf.id,
                    reason: 'explicit',
                  });
                }
              }
              router.push('/');
            }}
            className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-1.5 text-xs text-slate-400 transition hover:border-red-500/40 hover:text-red-300"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>خروج</span>
          </button>
        </div>
      </header>

      {transportMode === 'local_broadcast' &&
        typeof window !== 'undefined' &&
        !['localhost', '127.0.0.1'].includes(window.location.hostname) && (
          <div className="mb-5 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            ملاحظة: غرف الأونلاين بين أجهزة مختلفة على الإنترنت بتحتاج ضبط{' '}
            <code className="font-mono text-amber-300">Supabase</code> في إعدادات
            الموقع — أو تقدروا تلعبوا فوراً بوضع{' '}
            <span className="font-bold">موبايل واحد على الترابيزة</span>.
          </div>
        )}

      {mutationNotice && (
        <div
          role="alert"
          data-testid="store-write-error-banner"
          data-error-code={mutationNotice.code}
          data-simulated={simVerified?.sim === 'store_write' ? '1' : undefined}
          className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-red-500/40 bg-red-950/60 px-4 py-2.5 text-xs font-bold text-red-200"
        >
          <span>
            {mutationNotice.code === 'store_write_failed'
              ? USER_MESSAGES.store_write_retry_failed
              : `${mutationNotice.message} (${mutationNotice.code})`}
          </span>
          <button
            type="button"
            onClick={() => setMutationNotice(null)}
            className="text-red-300 hover:text-red-100 underline shrink-0"
          >
            إغلاق
          </button>
        </div>
      )}

      {!isSinglePhone &&
        sessionState !== 'host' &&
        sessionState !== 'guest' && (
          <div
            role="status"
            data-testid="disconnected-session-banner"
            className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-500/40 bg-red-950/70 px-4 py-2.5 text-xs font-bold text-red-200"
          >
            <span>جلستك مش متصلة، اضغط للاسترجاع</span>
            <button
              type="button"
              onClick={() => setBootstrapRetryNonce((n) => n + 1)}
              className="rounded-lg border border-red-400/50 bg-red-500/20 px-3 py-1 text-[11px] font-black text-red-100 hover:bg-red-500/30"
            >
              استرجاع الجلسة
            </button>
          </div>
        )}

      {room.interrogation?.lastAutoSkip?.playerId === profile.id &&
        room.interrogation?.lastAutoSkip?.restoredAt && (
          <div
            role="status"
            data-testid="restored-turn-banner"
            className="mb-3 rounded-2xl border border-emerald-500/40 bg-emerald-950/70 px-4 py-2 text-xs font-bold text-emerald-200"
          >
            رجعلك دورك
          </div>
        )}

      {isStaleSnapshot && (
        <div
          role="status"
          data-testid="stale-snapshot-banner"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500/40 bg-amber-950/70 px-4 py-2.5 text-xs font-bold text-amber-200"
        >
          <span>نسخة قديمة، بنحاول نرجع الجلسة</span>
          <button
            type="button"
            onClick={() => setBootstrapRetryNonce((n) => n + 1)}
            className="rounded-lg border border-amber-400/50 bg-amber-500/20 px-3 py-1 text-[11px] font-black text-amber-100 hover:bg-amber-500/30"
          >
            استرجاع الجلسة
          </button>
        </div>
      )}

      <GameStageStepper phase={renderPhase} />

      {/* Phase 5 Reveal & Leaderboard View */}
      {(() => {
        const revealView = resolveRevealView({
          phase: renderPhase,
          revealAvailable: revealAvailable || Boolean(room.revealToken),
          hasSolution: Boolean(room.activeCase?.solution),
        });
        if (revealView === 'reveal_loading') {
          return (
            <section
              data-testid="reveal-loading-panel"
              className="mx-auto max-w-md space-y-4 rounded-3xl border border-amber-500/35 bg-slate-900/90 p-6 text-center shadow-xl"
            >
              <h2 className="text-lg font-black text-amber-300">
                جارٍ فتح الكشف...
              </h2>
              <p className="text-xs text-slate-300">
                بنجيب نتيجة القضية النهائية من السيرفر.
              </p>
              <button
                type="button"
                onClick={() => {
                  const tok = roomTokenRef.current;
                  if (!tok) {
                    setBootstrapRetryNonce((n) => n + 1);
                    return;
                  }
                  void fetchRoomFromLocalServer(code, tok).then((srv) => {
                    if (srv) {
                      if (srv.activeCase?.solution) setRevealAvailable(true);
                      applyServerRoomState(srv);
                    }
                  });
                }}
                className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-black text-slate-950 hover:bg-amber-400"
              >
                إعادة المحاولة
              </button>
            </section>
          );
        }
        return null;
      })()}
      {renderPhase === 'reveal' &&
      room.activeCase &&
      room.activeCase.solution ? (
        <StagedRevealPanel
          room={room}
          caseData={room.activeCase as unknown as GeneratedCase}
          isHost={isHost}
          onChangeRevealStep={handleChangeRevealStep}
          onPlayNewCase={handlePlayNewCase}
          onReplaySameSeed={handleReplaySameSeed}
        />
      ) : renderPhase === 'reveal' ? null : renderPhase === 'voting' && room.activeCase ? (
        <VotingPanel
          room={room}
          caseData={room.activeCase}
          localPlayerId={profile.id}
          isHost={isHost}
          isSubmittingVote={isSubmittingVote}
          voteError={voteError}
          isClosingVoting={isClosingVoting}
          revealError={revealError}
          votesAreServerConfirmed={room.settings.mode !== 'single_phone'}
          onCastVote={handleCastVote}
          onCloseVotingAndReveal={() => void handleCloseVotingAndReveal()}
        />
      ) : renderPhase === 'discussion' && room.activeCase ? (
        <DiscussionRoom
          room={room}
          caseData={room.activeCase}
          roomToken={roomToken}
          localPlayerId={profile.id}
          isHost={isHost}
          simCapacity={
            simVerified?.sim === 'capacity' ? simVerified.simCapacity : undefined
          }
          simCapacitySimulated={simVerified?.sim === 'capacity'}
          investigation={
            room.investigation ??
            createInitialInvestigationProgress(room.settings.discussionMinutes)
          }
          onUnlockNextClueRound={handleUnlockNextClueRound}
          onHintConfirmed={handleHintConfirmed}
          onSubmitTheory={handleSubmitTheory}
          onAdjustTime={handleAdjustDiscussionTime}
          onBackToInterrogation={handleReturnToInterrogation}
          onStartVoting={handleStartVoting}
        />
      ) : renderPhase === 'duel' && room.activeCase ? (
        <DuelRoom
          room={room}
          caseData={room.activeCase}
          roomToken={roomToken}
          localPlayerId={profile.id}
          onDuelFinished={(rtok) => {
            if (rtok) {
              setRoom((prev) => (prev ? { ...prev, revealToken: rtok } : prev));
            }
          }}
        />
      ) : renderPhase === 'interrogation' && room.activeCase ? (
        <InterrogationRoom
          room={room}
          caseData={room.activeCase}
          roomToken={roomToken}
          localPlayerId={profile.id}
          isHost={isHost}
          caseGenMeta={isHost ? lastServerMeta : null}
          simCapacity={
            simVerified?.sim === 'capacity' ? simVerified.simCapacity : undefined
          }
          simCapacitySimulated={simVerified?.sim === 'capacity'}
          offlinePlayerIds={effectiveOfflinePlayerIds}
          estimatedServerNow={estimatedServerNow}
          isHydrating={syncState === 'hydrating'}
          autoSkipNotice={autoSkipBanner}
          onSyncServerRoom={handleSyncServerRoom}
          onRecordExchange={handleRecordExchange}
          onSkipTurn={handleSkipTurn}
          onExtendInterrogation={handleExtendInterrogation}
          onRequestForensic={handleRequestForensic}
          onViewBriefing={handleViewBriefingFromInterrogation}
          onUnlockNextClueRound={handleUnlockNextClueRound}
          onHintConfirmed={handleHintConfirmed}
          onEnterDiscussion={handleEnterDiscussion}
          onStartVoting={handleStartVoting}
        />
      ) : renderPhase === 'case_briefing' && room.activeCase ? (
        <CaseBriefingPanel
          caseData={room.activeCase}
          players={room.players}
          mode={room.settings.mode}
          isHost={isHost}
          isRegenerating={isGeneratingCase}
          hasActiveInterrogation={Boolean(room.interrogation?.messages.length)}
          issue={generationIssue}
          serverMeta={isHost ? lastServerMeta : null}
          simCapacity={
            simVerified?.sim === 'capacity' ? simVerified.simCapacity : undefined
          }
          simCapacitySimulated={simVerified?.sim === 'capacity'}
          onRetry={handleRegenerateNewSeed}
          onUseFallback={() => setGenerationIssue(null)}
          onStartInterrogation={handleStartInterrogation}
          onRegenerateNewSeed={handleRegenerateNewSeed}
          onBackToLobby={handleBackToLobby}
        />
      ) : renderPhase === 'briefing_preview' ? (
        <section className="space-y-6 rounded-3xl border border-amber-500/30 bg-slate-900/85 p-6 shadow-2xl sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-bold text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>جاهز للمرحلة 2: توليد والتحقق من القضية</span>
              </span>
              <h1 className="mt-3 text-2xl font-black text-white sm:text-3xl">
                ملف التحقيق اتقفل ومستني القضية!
              </h1>
              <p className="mt-1 text-sm text-slate-300">
                تم تثبيت فريق المحققين وإعدادات القضية والـ Seed بنجاح في المرحلة 1.
              </p>
            </div>
            {isHost && (
              <button
                type="button"
                onClick={handleBackToLobby}
                className="rounded-xl border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-bold text-slate-200 hover:border-amber-400/50"
              >
                الرجوع لتعديل الغرفة
              </button>
            )}
          </div>

          {/* Category Banner */}
          {room.settings.category === 'real_old' && (
            <div className="rounded-2xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm font-bold text-amber-200">
              لافتة القضية: &quot;مستوحاة من قضية حقيقية قديمة، الأسماء متغيرة&quot;
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-800 bg-slate-950/80 p-4">
              <div className="text-xs text-slate-400">قسم القضية</div>
              <div className="mt-1 text-sm font-black text-amber-300">
                {currentCategoryInfo?.title}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-950/80 p-4">
              <div className="text-xs text-slate-400">عدد المشتبه فيهم ومستوى التعقيد</div>
              <div className="mt-1 text-sm font-black text-white">
                {difficulty.suspectCount} مشتبه فيهم ({difficulty.levelLabel})
              </div>
              <div className="mt-1 text-[11px] text-slate-400">{difficulty.summaryAr}</div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-950/80 p-4">
              <div className="text-xs text-slate-400">كود القضية</div>
              <div dir="ltr" className="mt-1 font-mono text-base font-black text-amber-300">
                {room.settings.seed}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-950/80 p-4">
              <div className="text-xs text-slate-400">وضع اللعب</div>
              <div className="mt-1 text-sm font-black text-white">
                {isSinglePhone ? 'موبايل واحد على الترابيزة' : `غرفة أونلاين (${room.code})`}
              </div>
            </div>
          </div>

          {/* Players Lineup */}
          <div>
            <h2 className="mb-3 text-sm font-bold text-slate-300">
              فريق التحقيق ({room.players.length})
            </h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {room.players.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-col items-center rounded-2xl border border-slate-800 bg-slate-950/75 p-3 text-center"
                >
                  <PlayerAvatar config={p.avatar} expression={p.expression} size={74} />
                  <div className="mt-2 flex flex-wrap items-center justify-center gap-1 text-sm font-bold text-white">
                    <span>{p.name}</span>
                    {p.isHost && <Crown className="h-3.5 w-3.5 text-amber-400" />}
                    {effectiveOfflinePlayerIds.includes(p.id) && (
                      <span className="rounded-full border border-red-500/40 bg-red-950/70 px-2 py-0.5 text-[10px] font-bold text-red-300">
                        مفصول
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Players Roster Column */}
          <section className="space-y-4 lg:col-span-5">
            <div className="ebi-card rounded-3xl border border-slate-800 p-5">
              {!isSinglePhone && (
                <div className="mb-4 flex items-center justify-between rounded-2xl border-2 border-dashed border-amber-500/40 bg-slate-950/90 px-4 py-3">
                  <div>
                    <div className="text-[11px] font-bold text-slate-400">
                      تذكرة دخول الغرفة — ابعتها لصحابك
                    </div>
                    <div
                      dir="ltr"
                      className="font-mono text-2xl font-black tracking-[0.35em] text-amber-400"
                    >
                      {room.code}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyInviteLink}
                    className="ebi-btn-dark rounded-xl border border-amber-500/40 bg-slate-900 px-3 py-2 text-xs font-black text-amber-300"
                  >
                    {copiedLink ? 'اتنسخ ✓' : 'نسخ الرابط'}
                  </button>
                </div>
              )}

              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="h-5 w-5 text-amber-400" />
                  <h2 className="text-lg font-black text-white">
                    فريق المحققين ({room.players.length})
                  </h2>
                </div>

                {isSinglePhone ? (
                  <button
                    type="button"
                    disabled={room.players.length >= MAX_ROOM_PLAYERS}
                    onClick={() => {
                      if (room.players.length >= MAX_ROOM_PLAYERS) {
                        setLocalPlayerError(
                          `الغرفة مكتملة (الحد الأقصى ${MAX_ROOM_PLAYERS} لاعباً).`,
                        );
                        return;
                      }
                      setLocalPlayerError('');
                      setNewLocalAvatar(randomizeAvatar());
                      setShowAddLocalModal(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-black text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    <span>
                      {room.players.length >= MAX_ROOM_PLAYERS
                        ? `مكتملة (${MAX_ROOM_PLAYERS})`
                        : 'إضافة صاحب'}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleToggleReady}
                    className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25"
                  >
                    {room.players.find((p) => p.id === profile.id)?.isReady
                      ? 'جاهز ✓'
                      : 'اضغط لو جاهز'}
                  </button>
                )}
              </div>

              {localPlayerError && (
                <div
                  role="alert"
                  className="mb-3 rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs font-bold text-red-200"
                >
                  {localPlayerError}
                </div>
              )}

              {/* Players List */}
              <div className="space-y-2.5">
                {room.players.map((p) => {
                  const isMe = p.id === profile.id;
                  return (
                    <div
                      key={p.id}
                      className={`flex items-center justify-between gap-3 rounded-2xl border p-2.5 transition ${
                        isMe
                          ? 'border-amber-500/40 bg-amber-500/5'
                          : 'border-slate-800 bg-slate-950/70'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <PlayerAvatar
                          config={p.avatar}
                          expression={p.expression}
                          size={54}
                        />
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5 text-sm font-extrabold text-white">
                            <span>{p.name}</span>
                            {p.isHost && (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                                <Crown className="h-3 w-3" />
                                المضيف
                              </span>
                            )}
                            {effectiveOfflinePlayerIds.includes(p.id) && (
                              <span className="rounded-full border border-red-500/40 bg-red-950/70 px-2 py-0.5 text-[10px] font-bold text-red-300">
                                مفصول
                              </span>
                            )}
                            {isMe && !isSinglePhone && (
                              <span className="text-[11px] font-semibold text-slate-400">
                                (أنت)
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            {p.isReady ? 'جاهز للتحقيق' : 'لسه بيستعد...'}
                          </div>
                        </div>
                      </div>

                      {isHost && !p.isHost && (
                        <button
                          type="button"
                          onClick={() => handleRemovePlayer(p.id)}
                          className="rounded-lg p-1.5 text-slate-500 transition hover:bg-red-500/10 hover:text-red-400"
                          title="إزالة من الغرفة"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {isHost &&
                room.settings.mode !== 'single_phone' &&
                room.players.some((p) => !p.isHost && !p.isReady) && (
                  <div
                    role="status"
                    data-testid="unready-players-warning"
                    className="mt-3 rounded-xl border border-amber-500/35 bg-amber-950/35 px-3 py-2 text-xs font-semibold text-amber-200"
                  >
                    {room.players
                      .filter((p) => !p.isHost && !p.isReady)
                      .map((p) => p.name)
                      .join('، ')}{' '}
                    لسه مش جاهز — هيدخل الترتيب برضه
                  </div>
                )}

              {/* Expression Preview Bar */}
              <div className="mt-4 rounded-2xl border border-slate-800 bg-slate-950/70 p-3">
                <p className="mb-2 text-[11px] font-semibold text-slate-400">
                  معاينة تعابير الأفاتار في اللحظات الحاسمة (اتهام / كشف):
                </p>
                <div className="grid grid-cols-4 gap-1.5">
                  {EXPRESSIONS.map((exp) => (
                    <button
                      key={exp.id}
                      type="button"
                      onClick={() => handlePreviewRoomExpression(exp.id)}
                      className="rounded-lg border border-slate-800 bg-slate-900 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-amber-400/50 hover:text-amber-200"
                    >
                      {exp.badge} {exp.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Add Local Player Inline Card */}
            {isSinglePhone && showAddLocalModal && (
              <form
                onSubmit={handleAddLocalPlayer}
                className="space-y-4 rounded-3xl border border-amber-500/40 bg-slate-900/95 p-5 shadow-2xl"
              >
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-base font-black text-amber-300">
                    <Plus className="h-4 w-4" />
                    <span>محقق جديد على نفس الموبايل</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowAddLocalModal(false)}
                    className="text-xs text-slate-400 hover:text-white"
                  >
                    إلغاء
                  </button>
                </div>

                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={24}
                  value={newLocalName}
                  onChange={(e) => setNewLocalName(e.target.value)}
                  placeholder="اسم صاحبك..."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white focus:border-amber-400 focus:outline-none"
                />

                <AvatarBuilder
                  value={newLocalAvatar}
                  onChange={setNewLocalAvatar}
                  compact
                />

                <button
                  type="submit"
                  className="w-full rounded-xl bg-amber-500 py-2.5 text-sm font-black text-slate-950 hover:bg-amber-400"
                >
                  تثبيت المحقق في القعدة
                </button>
              </form>
            )}
          </section>

          {/* Game Setup Column */}
          <section className="space-y-5 lg:col-span-7">
            <div className="ebi-card rounded-3xl border border-slate-800 p-5 sm:p-6">
              <div className="mb-5 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sliders className="h-5 w-5 text-amber-400" />
                  <h2 className="text-lg font-black text-white">
                    إعدادات القضية والصعوبة
                  </h2>
                </div>
                {!isHost && (
                  <span className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-[11px] text-slate-400">
                    المضيف هو اللي بيعدل الإعدادات
                  </span>
                )}
              </div>

              {/* Suspect Count & Auto-scaled Difficulty */}
              <div className="mb-6 rounded-2xl border border-amber-500/20 bg-slate-950/80 p-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="suspect-slider"
                    className="text-sm font-extrabold text-white"
                  >
                    عدد المشتبه فيهم:{' '}
                    <span className="font-mono text-lg text-amber-400">
                      {room.settings.suspectCount}
                    </span>
                  </label>
                  <span className="rounded-full border border-amber-400/30 bg-amber-500/15 px-3 py-0.5 text-xs font-bold text-amber-200">
                    مستوى الصعوبة: {difficulty.levelLabel}
                  </span>
                </div>

                <input
                  id="suspect-slider"
                  type="range"
                  min={MIN_SUSPECTS}
                  max={MAX_SUSPECTS}
                  disabled={!isHost}
                  value={room.settings.suspectCount}
                  onChange={(e) =>
                    handleSettingsPatch({
                      suspectCount: Number(e.target.value),
                    })
                  }
                  className="mb-3 w-full accent-amber-500 disabled:opacity-60"
                />

                {/* 4 Auto-Scaled Complexity Metrics */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-2.5 text-center">
                    <div className="font-mono text-lg font-black text-amber-300">
                      {difficulty.cluesCount}
                    </div>
                    <div className="text-[11px] text-slate-400">أدلة مترابطة</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-2.5 text-center">
                    <div className="font-mono text-lg font-black text-red-300">
                      {difficulty.contradictionsCount}
                    </div>
                    <div className="text-[11px] text-slate-400">تناقضات مخفية</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-2.5 text-center">
                    <div className="font-mono text-lg font-black text-sky-300">
                      {difficulty.redHerringsCount}
                    </div>
                    <div className="text-[11px] text-slate-400">أدلة مضللة</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-2.5 text-center">
                    <div className="font-mono text-lg font-black text-emerald-300">
                      {difficulty.connectionsDepth}
                    </div>
                    <div className="text-[11px] text-slate-400">خطوات استنتاج</div>
                  </div>
                </div>
                <p className="mt-2.5 text-[11px] text-slate-400">
                  كل ما تزود عدد المشتبه فيهم، الأدلة والتناقضات والأدلة المضللة
                  بتزيد تلقائياً عشان التحقيق يبقى أعمق بجد مش مجرد شخصيات أكتر.
                </p>
              </div>

              {/* Case Category */}
              <div className="mb-6 space-y-2.5">
                <label className="block text-sm font-extrabold text-white">
                  قسم القضية
                </label>
                <div className="grid gap-2.5">
                  {CASE_CATEGORY_OPTIONS.map((cat) => {
                    const selected = room.settings.category === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        disabled={!isHost}
                        onClick={() => handleSettingsPatch({ category: cat.id })}
                        className={`rounded-2xl border p-3.5 text-right transition disabled:cursor-not-allowed ${
                          selected
                            ? 'border-amber-400 bg-amber-500/10'
                            : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-black text-white">
                            {cat.title}
                          </span>
                          <span className="rounded-full border border-amber-500/30 bg-slate-900 px-2.5 py-0.5 text-[10px] font-bold text-amber-300">
                            {cat.badge}
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-400">
                          {cat.description}
                        </p>
                        {cat.id === 'real_old' && (
                          <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-emerald-300">
                            <FileWarning className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              متاح {enabledRealOldCount} قضية موثقة جاهزة (و{caveatDisabledCount} قضية
                              بملاحظات مراجعة معطلة من الإعدادات لحين التحقق).
                            </span>
                          </p>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Historical Case Selector when real_old */}
              {room.settings.category === 'real_old' &&
                enabledHistoricalOptions.length > 0 && (
                  <div className="relative z-20 mb-6 space-y-2.5 pointer-events-auto">
                    <label
                      htmlFor="historical-case-select"
                      className="block text-sm font-extrabold text-white"
                    >
                      اختيار قضية تاريخية معيّنة (أو عشوائي حسب كود القضية)
                    </label>
                    <div
                      id="historical-case-select"
                      role="listbox"
                      aria-label="اختيار قضية تاريخية"
                      className="max-h-56 space-y-1.5 overflow-y-auto rounded-2xl border border-slate-700 bg-slate-950/90 p-2"
                    >
                      <button
                        type="button"
                        data-historical-id=""
                        disabled={!isHost}
                        aria-pressed={selectedHistoricalId === ''}
                        onClick={() => setSelectedHistoricalId('')}
                        className={`relative z-10 flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-right text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-65 ${
                          selectedHistoricalId === ''
                            ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                            : 'border-slate-800 bg-slate-900/75 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        <span>اختيار تلقائي حسب كود القضية</span>
                        {selectedHistoricalId === '' && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                        )}
                      </button>
                      {enabledHistoricalOptions.map((c) => {
                        const isPicked = selectedHistoricalId === c.id;
                        return (
                          <button
                            key={c.id}
                            type="button"
                            data-historical-id={c.id}
                            disabled={!isHost}
                            aria-pressed={isPicked}
                            onClick={() => setSelectedHistoricalId(c.id)}
                            className={`relative z-10 flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-right text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-65 ${
                              isPicked
                                ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                                : 'border-slate-800 bg-slate-900/75 text-slate-300 hover:border-slate-600'
                            }`}
                          >
                            <span>
                              [{c.id}] {c.country} ({c.year}) — {c.category} ({c.trick_ar})
                            </span>
                            {isPicked && (
                              <Check className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

              {/* Egyptian Setting selector when fictional or inspired */}
              {room.settings.category !== 'real_old' && (
                <div className="mb-6">
                  <label className="mb-2 block text-sm font-extrabold text-white">
                    مكان وأجواء القضية
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {EGYPTIAN_SETTING_OPTIONS.map((loc) => {
                      const active = room.settings.egyptianSetting === loc.id;
                      return (
                        <button
                          key={loc.id}
                          type="button"
                          disabled={!isHost}
                          onClick={() =>
                            handleSettingsPatch({ egyptianSetting: loc.id })
                          }
                          className={`rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                            active
                              ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                              : 'border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          {loc.emoji} {loc.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Seed Input */}
              <div className="mb-6 flex flex-wrap items-end gap-3 rounded-2xl border border-slate-800 bg-slate-950/70 p-3.5">
                <div className="min-w-[180px] flex-1">
                  <label
                    htmlFor="case-seed"
                    className="mb-1 block text-xs font-bold text-slate-300"
                  >
                    كود القضية للمشاركة أو الإعادة
                  </label>
                  <input
                    id="case-seed"
                    type="text"
                    disabled={!isHost}
                    dir="ltr"
                    value={room.settings.seed}
                    onChange={(e) =>
                      handleSettingsPatch({
                        seed: e.target.value.toUpperCase().slice(0, 16),
                      })
                    }
                    className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm font-bold text-amber-300 focus:border-amber-400 focus:outline-none disabled:opacity-70"
                  />
                </div>
                {isHost && (
                  <button
                    type="button"
                    onClick={() =>
                      handleSettingsPatch({ seed: generateCaseSeed() })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-xs font-bold text-slate-200 transition hover:border-amber-400/50 hover:text-amber-300"
                  >
                    <Dices className="h-4 w-4 text-amber-400" />
                    <span>كود جديد</span>
                  </button>
                )}
              </div>

              {/* Offline Fallback Toggle for Testing / Saving Quota */}
              {isHost && room.settings.category !== 'real_old' && (
                <label className="mb-4 flex cursor-pointer items-center gap-2.5 rounded-2xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={forceFallbackMode}
                    onChange={(e) => setForceFallbackMode(e.target.checked)}
                    className="h-4 w-4 rounded accent-amber-500"
                  />
                  <span>
                    تشغيل الوضع المبسط (24 قضية مكتوبة بدون ذكاء اصطناعي — ردود مبرمجة حسب نوع السؤال لتجربة سريعة أو توفير الحصة)
                  </span>
                </label>
              )}

              {aiUnavailablePrompt && (
                <div
                  role="alert"
                  className="mb-4 space-y-3 rounded-2xl border-2 border-amber-500/50 bg-amber-950/35 p-4 text-xs"
                >
                  <div className="font-black text-amber-300">
                    تنبيه جاهزية الذكاء الاصطناعي
                  </div>
                  <p className="leading-relaxed text-amber-100">
                    {aiUnavailablePrompt.messageAr}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void requestAndStartCase({
                          overrideSeed: aiUnavailablePrompt.overrideSeed,
                          forceFallbackOverride: true,
                          skipReadinessCheck: true,
                        })
                      }
                      className="ebi-btn-amber rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-black text-slate-950"
                    >
                      كمّل بقضية احتياطية دلوقتي
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void requestAndStartCase({
                          overrideSeed: aiUnavailablePrompt.overrideSeed,
                          bypassCache: true,
                        })
                      }
                      className="rounded-xl border border-amber-400/40 bg-slate-900 px-3.5 py-2 text-xs font-bold text-amber-200 hover:bg-slate-800"
                    >
                      استنّى وحاول بالذكاء الاصطناعي تاني
                    </button>
                    <button
                      type="button"
                      onClick={() => setAiUnavailablePrompt(null)}
                      className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-bold text-slate-400 hover:text-white"
                    >
                      إلغاء
                    </button>
                  </div>
                </div>
              )}

              {generationIssue && (
                <div
                  role="alert"
                  className="mb-4 rounded-2xl border border-red-500/40 bg-red-950/50 px-4 py-3 text-xs font-bold text-red-200"
                >
                  <p>{generationIssue.message}</p>
                  {generationIssue.code && (
                    <p className="mt-0.5 font-mono text-[10px] text-red-300/80">
                      code: {generationIssue.code}
                    </p>
                  )}
                </div>
              )}

              {/* Start Action */}
              {isHost ? (
                <button
                  type="button"
                  disabled={isGeneratingCase}
                  onClick={() => void requestAndStartCase()}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-amber-500 to-amber-600 py-4 text-base font-black text-slate-950 shadow-lg transition hover:brightness-105 active:scale-[0.99] disabled:opacity-70"
                >
                  {isGeneratingCase ? (
                    <>
                      <RefreshCw className="h-5 w-5 animate-spin" />
                      <span>جاري توليد القضية والتحقق المنطقي...</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-5 w-5 fill-current" />
                      <span>بدء التحقيق وتجهيز القضية</span>
                    </>
                  )}
                </button>
              ) : (
                <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-800 bg-slate-950/70 py-3.5 text-sm font-semibold text-slate-300">
                  <Sparkles className="h-4 w-4 text-amber-400" />
                  <span>في انتظار المضيف يبدأ القضية...</span>
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </main>
  );
};
