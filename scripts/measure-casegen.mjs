#!/usr/bin/env node
/**
 * EBI case-generation measurement script (Retest-4 / Batch 0).
 *
 * Hits `/api/cases/generate` directly N times per suspect count and prints:
 *   - success counts per `servedFrom`
 *   - p50 / p95 of client-observed latency and server `totalMs`
 *   - every response slower than 45s
 *
 * Usage (PowerShell):
 *   $env:EBI_BASE_URL   = "https://ebi-game-cyi2.vercel.app"
 *   $env:EBI_ROOM_CODE  = "ABC123"          # a room where you are the host
 *   $env:EBI_ROOM_TOKEN = "<host roomToken>" # never printed by this script
 *   node scripts/measure-casegen.mjs --runs 5 --counts 3,5,7 --category fictional
 *
 * Notes:
 *   - The route rate-limits AI generation at 15 requests / 10 min per IP.
 *     The default plan (5 runs x 3 counts) fits exactly in that window.
 *   - The room token is a secret: it is sent only as a header and never logged.
 */

const SLOW_THRESHOLD_MS = 45_000;
const CLIENT_TIMEOUT_MS = 70_000;

function parseArgs(argv) {
  const out = { runs: 5, counts: [3, 5, 7], category: 'fictional', setting: 'random' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--runs' && value) {
      out.runs = Math.max(1, Number.parseInt(value, 10) || 5);
      i += 1;
    } else if (key === '--counts' && value) {
      out.counts = value
        .split(',')
        .map((x) => Number.parseInt(x.trim(), 10))
        .filter((x) => Number.isFinite(x) && x > 0);
      i += 1;
    } else if (key === '--category' && value) {
      out.category = value;
      i += 1;
    } else if (key === '--setting' && value) {
      out.setting = value;
      i += 1;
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

async function runOnce({ baseUrl, roomCode, roomToken, category, setting, suspectCount, seed }) {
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
      };
    }
    return {
      ok: true,
      status: res.status,
      clientMs,
      servedFrom: payload.serverMeta?.servedFrom ?? 'unknown',
      serverTotalMs: payload.serverMeta?.serverTimings?.totalMs ?? null,
      deadlineMs: payload.serverMeta?.deadlineMs ?? null,
      requestId: payload.serverMeta?.requestId ?? null,
      suspects: Array.isArray(payload.caseData?.suspects)
        ? payload.caseData.suspects.length
        : null,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      clientMs: Date.now() - startedAt,
      code: err?.name === 'AbortError' ? 'client_timeout' : 'network',
      requestId: null,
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

  for (const suspectCount of opts.counts) {
    for (let run = 1; run <= opts.runs; run += 1) {
      const seed = `M${stamp}-${suspectCount}-${run}`.slice(0, 24);
      const r = await runOnce({
        baseUrl,
        roomCode,
        roomToken,
        category: opts.category,
        setting: opts.setting,
        suspectCount,
        seed,
      });
      results.push({ suspectCount, run, ...r });
      const tag = r.ok ? r.servedFrom : `FAIL:${r.code}`;
      console.log(
        `[${suspectCount} suspects #${run}] ${tag} client=${fmtMs(r.clientMs)} server=${fmtMs(
          r.serverTotalMs,
        )} status=${r.status} requestId=${r.requestId ?? '-'}`,
      );
    }
  }

  console.log('\n===== Summary =====');
  for (const suspectCount of opts.counts) {
    const rows = results.filter((r) => r.suspectCount === suspectCount);
    const byServed = {};
    for (const r of rows) {
      const key = r.ok ? r.servedFrom : `FAIL:${r.code}`;
      byServed[key] = (byServed[key] ?? 0) + 1;
    }
    const clientTimes = rows.map((r) => r.clientMs);
    const serverTimes = rows.filter((r) => r.serverTotalMs !== null && r.serverTotalMs !== undefined).map((r) => r.serverTotalMs);
    console.log(
      `${suspectCount} suspects: n=${rows.length} ${JSON.stringify(byServed)} ` +
        `client p50=${fmtMs(percentile(clientTimes, 50))} p95=${fmtMs(percentile(clientTimes, 95))} ` +
        `server p50=${fmtMs(percentile(serverTimes, 50))} p95=${fmtMs(percentile(serverTimes, 95))}`,
    );
  }

  const slow = results.filter((r) => r.clientMs > SLOW_THRESHOLD_MS);
  console.log(`\nResponses > ${SLOW_THRESHOLD_MS / 1000}s: ${slow.length}`);
  for (const r of slow) {
    console.log(
      `  - ${r.suspectCount} suspects #${r.run}: client=${fmtMs(r.clientMs)} ${r.ok ? r.servedFrom : r.code} requestId=${r.requestId ?? '-'}`,
    );
  }
  const failures = results.filter((r) => !r.ok);
  console.log(`Failures: ${failures.length}/${results.length}`);
}

main().catch((err) => {
  console.error('measure-casegen crashed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
