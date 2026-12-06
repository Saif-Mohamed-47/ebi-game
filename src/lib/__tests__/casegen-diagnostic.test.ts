import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { clearCaseCache, clearWarmPool } from '@/lib/cache/case-cache';
import { generateOrLoadCase, type LlmCaller } from '@/lib/cases/case-engine';
import { callLlmJson, type LlmJsonCallOptions } from '@/lib/llm/provider';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';

if (process.env.EBI_DIAG_CASEGEN === '1' && !process.env.GEMINI_API_KEY) {
  const envPath = path.join(process.cwd(), '.env.local');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && !process.env[m[1]!]) {
        process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
      }
    }
  }
}

const enabled =
  process.env.EBI_DIAG_CASEGEN === '1' && Boolean(process.env.GEMINI_API_KEY);

interface DiagRow {
  n: number;
  run: number;
  genMs: number;
  verMs: number;
  outChars: number;
  culpritMatch: string;
  keyClueCited: string;
  requiresInterr: string;
  verdict: string;
  reason: string;
}

describe.skipIf(!enabled)('casegen diagnostic (live LLM)', () => {
  it(
    'runs live diagnostic across 3, 5, and 7 suspects and prints summary table',
    async () => {
      const runsPerCount = Math.max(1, Number(process.env.EBI_DIAG_N ?? 3));
      const rows: DiagRow[] = [];
      const verdictCounts: Record<string, number> = {};
      const failureCounts: Record<string, number> = {};

      for (const n of [3, 5, 7]) {
        for (let i = 1; i <= runsPerCount; i += 1) {
          clearCaseCache();
          clearWarmPool();
          resetAllApiRateLimits();

          let lastGenMs = 0;
          let lastVerMs = 0;
          let lastOutChars = 0;
          let lastVerData: Record<string, unknown> | null = null;
          const setLastVerData = (d: Record<string, unknown>) => {
            lastVerData = d;
          };
          let expectedCulpritId = '';

          const wrappedCaller: LlmCaller = async <T>(
            opts: LlmJsonCallOptions,
          ) => {
            const t0 = Date.now();
            const isVerifier =
              opts.systemPrompt.includes('Logic Verifier') ||
              opts.systemPrompt.includes('محقق منطقي');
            const res = await callLlmJson<T>(opts);
            const dt = Date.now() - t0;
            const chars = JSON.stringify(res.data).length;
            if (isVerifier) {
              lastVerMs += dt;
              setLastVerData(res.data as unknown as Record<string, unknown>);
            } else {
              lastGenMs += dt;
              lastOutChars = chars;
              const genObj = res.data as unknown as {
                solution?: { culpritId?: string };
              };
              expectedCulpritId = genObj.solution?.culpritId ?? '';
            }
            return res;
          };

          const c = await generateOrLoadCase({
            seed: `DIAG-${n}-${i}-${Date.now().toString().slice(-4)}`,
            category: 'fictional',
            egyptianSetting: 'random',
            suspectCount: n,
            bypassCache: true,
            llmCaller: wrappedCaller,
          });

          const verdict =
            c.generationMeta.mode === 'offline_fallback'
              ? 'fallback'
              : c.generationMeta.verifiedByAi
                ? c.difficultyTag === 'clue_deducible'
                  ? 'salvaged'
                  : 'passed'
                : 'unverified';
          verdictCounts[verdict] = (verdictCounts[verdict] ?? 0) + 1;

          const reason =
            c.generationMeta.failureReason ??
            (c.generationMeta.fallbackReason ? 'fallback' : 'ok');
          if (verdict === 'fallback') {
            failureCounts[reason] = (failureCounts[reason] ?? 0) + 1;
          }

          const verSnapshot = lastVerData as Record<string, unknown> | null;
          const verCulprit = String(verSnapshot?.culpritId ?? '');
          const cited = Array.isArray(verSnapshot?.evidenceClueIds)
            ? verSnapshot.evidenceClueIds.join(',')
            : '';

          rows.push({
            n,
            run: i,
            genMs: lastGenMs,
            verMs: lastVerMs,
            outChars: lastOutChars,
            culpritMatch:
              verCulprit && expectedCulpritId
                ? `${verCulprit === expectedCulpritId}`
                : '-',
            keyClueCited: cited || '-',
            requiresInterr: String(verSnapshot?.requiresInterrogation ?? '-'),
            verdict,
            reason,
          });
        }
      }

      console.table(rows);
      console.info('[EBI Diag] Verdicts:', JSON.stringify(verdictCounts));
      console.info('[EBI Diag] Failures:', JSON.stringify(failureCounts));

      if (process.env.EBI_DIAG_STRICT === '1') {
        const fbCount = verdictCounts.fallback ?? 0;
        expect(fbCount).toBeLessThanOrEqual(rows.length / 2);
      }
    },
    300_000,
  );
});
