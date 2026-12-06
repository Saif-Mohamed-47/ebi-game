#!/usr/bin/env node
/**
 * EBI case-generation measurement script (Retest-6 / Batch 3).
 *
 * Hits `/api/cases/generate` directly N times per mode (`3,5,7,duel`) and prints:
 *   - success counts per `servedFrom` (separating `cacheFallback` from `cache`)
 *   - p50 / p95 of client-observed latency and server `totalMs`
 *   - `attemptKinds` histogram + `requestId`/`failureReason` for every fallback
 *   - every response slower than 42s
 */

const SLOW_THRESHOLD_MS = 42_000;
const CLIENT_TIMEOUT_MS = 55_000;

function parseModesArg(val) {
  return val
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
    .map((token) =>
      token === 'duel'
        ? { key: 'duel', suspectCount: 5, mode: 'duel' }
        : {
            key: `s${Number.parseInt(token, 10) || 5}`,
            suspectCount: Number.parseInt(token, 10) || 5,
            mode: 'online',
          },
    );
}

function parseArgs(argv) {
  const out = {
    runs: 3,
    targets: parseModesArg('3,5,7,duel'),
    category: 'fictional',
    setting: 'random',
    bypassCache: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--runs' && value) {
      out.runs = Math.max(1, Number.parseInt(value, 10) || 3);
      i += 1;
    } else if ((key === '--modes' || key === '--counts') && value) {
      out.targets = parseModesArg(value);
      i += 1;
    } else if (key === '--category' && value) {
      out.category = value;
      i += 1;
    } else if (key === '--setting' && value) {
      out.setting = value;
      i += 1;
    } else if (key === '--use-cache') {
      out.bypassCache = false;
    }
  }
  return out;
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function fmtMs(ms) {
  return ms === null || ms === undefined ? '-' : `${(ms / 1000).toFixed(1)}s`;
}

async function runOnce({
  baseUrl,
  roomCode,
  roomToken,
  category,
  setting,
  suspectCount,
  mode,
  seed,
  bypassCache,
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/cases/generate`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-ebi-room-token': roomToken,
      },
      body: JSON.stringify({
        roomCode,
        seed,
        category,
        egyptianSetting: setting,
        suspectCount,
        mode,
        bypassCache,
        excludeCaseIds: [],
      }),
    });
    const clientMs = Date.now() - startedAt;
    const payload = await res.json().catch(() => null);
    if (!res.ok || !payload?.ok) {
      return {
        ok: false,
        status: res.status,
        clientMs,
        code: payload?.code ?? `http_${res.status}`,
        requestId: payload?.requestId ?? null,
        attemptKinds: [],
      };
    }
    const servedFrom = payload.serverMeta?.servedFrom ?? 'unknown';
    const isFallbackCache =
      servedFrom === 'cache' &&
      payload.caseData?.generationMeta?.mode === 'offline_fallback';
    return {
      ok: true,
      status: res.status,
      clientMs,
      servedFrom,
      cacheFallback: isFallbackCache || payload.serverMeta?.cachedCaseKind === 'fallback',
      serverTotalMs: payload.serverMeta?.serverTimings?.totalMs ?? null,
      deadlineMs: payload.serverMeta?.deadlineMs ?? null,
      requestId: payload.serverMeta?.requestId ?? null,
      attemptKinds: payload.serverMeta?.attemptKinds ?? [],
      failureReason: payload.caseData?.generationMeta?.failureReason ?? null,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      clientMs: Date.now() - startedAt,
      code: err?.name === 'AbortError' ? 'client_timeout' : 'network',
      requestId: null,
      attemptKinds: [],
    };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const baseUrl = process.env.EBI_BASE_URL || 'http://localhost:3000';
  const roomCode = process.env.EBI_ROOM_CODE;
  const roomToken = process.env.EBI_ROOM_TOKEN;
  if (!roomCode || !roomToken) {
    console.error('Set EBI_ROOM_CODE and EBI_ROOM_TOKEN (host session) before running.');
    process.exit(2);
  }
  const opts = parseArgs(process.argv.slice(2));
  const stamp = Date.now().toString(36).toUpperCase();
  const results = [];

  for (const target of opts.targets) {
    for (let run = 1; run <= opts.runs; run += 1) {
      const seed = `M${stamp}-${target.key}-${run}`.slice(0, 24);
      const r = await runOnce({
        baseUrl,
        roomCode,
        roomToken,
        category: opts.category,
        setting: opts.setting,
        suspectCount: target.suspectCount,
        mode: target.mode,
        seed,
        bypassCache: opts.bypassCache,
      });
      results.push({ key: target.key, run, ...r });
      const tag = r.ok ? r.servedFrom : `FAIL:${r.code}`;
      console.log(
        `[${target.key} #${run}] ${tag} client=${fmtMs(r.clientMs)} server=${fmtMs(
          r.serverTotalMs,
        )} status=${r.status} requestId=${r.requestId ?? '-'}`,
      );
      if (r.ok && r.servedFrom === 'fallback') {
        console.log(
          `   fallback detail: requestId=${r.requestId ?? '-'} failureReason=${r.failureReason ?? '-'}`,
        );
      }
    }
  }

  console.log('\n===== Summary =====');
  for (const target of opts.targets) {
    const rows = results.filter((r) => r.key === target.key);
    const byServed = {};
    const kindsHist = {};
    let cacheFallback = 0;
    for (const r of rows) {
      const key = r.ok ? r.servedFrom : `FAIL:${r.code}`;
      byServed[key] = (byServed[key] ?? 0) + 1;
      if (r.cacheFallback) cacheFallback += 1;
      for (const ak of r.attemptKinds ?? []) {
        kindsHist[ak.kind] = (kindsHist[ak.kind] ?? 0) + 1;
      }
    }
    const clientTimes = rows.map((r) => r.clientMs);
    const serverTimes = rows
      .filter((r) => r.serverTotalMs !== null && r.serverTotalMs !== undefined)
      .map((r) => r.serverTotalMs);
    console.log(
      `${target.key}: n=${rows.length} ${JSON.stringify(byServed)} cacheFallback=${cacheFallback} ` +
        `client p50=${fmtMs(percentile(clientTimes, 50))} p95=${fmtMs(percentile(clientTimes, 95))} ` +
        `server p50=${fmtMs(percentile(serverTimes, 50))} p95=${fmtMs(percentile(serverTimes, 95))} ` +
        `attemptKinds=${JSON.stringify(kindsHist)}`,
    );
  }

  const slow = results.filter((r) => r.clientMs > SLOW_THRESHOLD_MS);
  console.log(`\nResponses > ${SLOW_THRESHOLD_MS / 1000}s: ${slow.length}`);
  for (const r of slow) {
    console.log(
      `  - ${r.key} #${r.run}: client=${fmtMs(r.clientMs)} ${r.ok ? r.servedFrom : r.code} requestId=${r.requestId ?? '-'}`,
    );
  }
  const failures = results.filter((r) => !r.ok);
  console.log(`Failures: ${failures.length}/${results.length}`);
}

main().catch((err) => {
  console.error('measure-casegen crashed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
