import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CaseBriefingPanel } from '@/components/case/CaseBriefingPanel';
import { buildFallbackCase } from '@/data/fallback-cases';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  deriveCaseStatusLabel,
  formatFailureReasonForPlayer,
} from '@/lib/cases/case-shape';
import type { ClientCaseData } from '@/types/cases';

function makeCaseForMode(
  overrides: Partial<ClientCaseData['generationMeta']>,
): ClientCaseData {
  const fb = buildFallbackCase({
    seed: 'BADGE-TEST',
    category: 'fictional',
    egyptianSetting: 'ahwa',
    suspectCount: 3,
  });
  const pub = sanitizeCaseForClient(fb);
  return {
    ...pub,
    generationMeta: {
      ...pub.generationMeta,
      ...overrides,
    },
  };
}

describe('deriveCaseStatusLabel & CaseBriefingPanel 4-state badge rendering', () => {
  it('never grants verified status when verifiedByAi is false on AI mode', () => {
    const status = deriveCaseStatusLabel({
      mode: 'ai_gemini',
      verifiedByAi: false,
      failureReason: 'wrong_culprit',
    });
    expect(status.kind).toBe('unverified_ai');
    expect(status.verified).toBe(false);
    expect(status.label).not.toContain('✓');
    expect(status.reasonAr).toBeTruthy();
    expect(status.reasonAr).not.toContain('wrong_culprit');
    expect(status.reasonAr).not.toContain('verifier');
  });

  it('translates all internal failure codes without leaking internal identifiers', () => {
    for (const code of [
      'wrong_culprit',
      'ambiguous_case',
      'logical_hole',
      'invalid_contradiction',
      'verifier_empty',
      'verifier',
      'provider_error',
    ]) {
      const msg = formatFailureReasonForPlayer(code);
      expect(msg).not.toContain(code);
    }
  });

  it('renders verified_ai, unverified_ai, historical_direct, and offline_fallback badges accurately', () => {
    const noop = () => {};

    const verifiedHtml = renderToStaticMarkup(
      React.createElement(CaseBriefingPanel, {
        caseData: makeCaseForMode({ mode: 'ai_gemini', verifiedByAi: true }),
        players: [],
        isHost: true,
        isRegenerating: false,
        onStartInterrogation: noop,
        onRegenerateNewSeed: noop,
        onBackToLobby: noop,
      }),
    );
    expect(verifiedHtml).toContain('تحقيق ذكي + تحقق منطقي ✓');

    const unverifiedHtml = renderToStaticMarkup(
      React.createElement(CaseBriefingPanel, {
        caseData: makeCaseForMode({
          mode: 'ai_gemini',
          verifiedByAi: false,
          failureReason: 'wrong_culprit',
          fallbackReason: 'قضية مولّدة',
        }),
        players: [],
        isHost: true,
        isRegenerating: false,
        onStartInterrogation: noop,
        onRegenerateNewSeed: noop,
        onBackToLobby: noop,
      }),
    );
    expect(unverifiedHtml).not.toContain('✓');
    expect(unverifiedHtml).not.toContain('wrong_culprit');
    expect(unverifiedHtml).toContain('التحقق المنطقي ما اكتملش');
    expect(unverifiedHtml).toContain('جرّب توليد تاني');

    const historicalHtml = renderToStaticMarkup(
      React.createElement(CaseBriefingPanel, {
        caseData: makeCaseForMode({
          mode: 'historical_direct',
          verifiedByAi: true,
        }),
        players: [],
        isHost: true,
        isRegenerating: false,
        onStartInterrogation: noop,
        onRegenerateNewSeed: noop,
        onBackToLobby: noop,
      }),
    );
    expect(historicalHtml).toContain('أرشيف القضايا الحقيقية الموثّق ✓');

    const fallbackHtml = renderToStaticMarkup(
      React.createElement(CaseBriefingPanel, {
        caseData: makeCaseForMode({
          mode: 'offline_fallback',
          verifiedByAi: false,
        }),
        players: [],
        isHost: true,
        isRegenerating: false,
        onStartInterrogation: noop,
        onRegenerateNewSeed: noop,
        onBackToLobby: noop,
      }),
    );
    expect(fallbackHtml).toContain('الوضع المبسط');
    expect(fallbackHtml).not.toContain('✓');
  });
});
