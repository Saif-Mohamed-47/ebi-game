'use client';

import { avatarSvgToDataUrl } from '@/lib/avatar-svg';
import { formatArabicPoints } from '@/lib/format-arabic';
import type { GeneratedCase } from '@/types/cases';
import type { GameScoreSummary } from '@/types/game';

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 2);
}

/**
 * Generates a 1080x1350 PNG image summarizing the EBI investigation session,
 * featuring each player's customized SVG avatar, expression, score, and the case seed.
 */
export async function generateResultShareCardPng(params: {
  caseData: GeneratedCase;
  summary: GameScoreSummary;
  roomCode: string;
}): Promise<{ dataUrl: string; blob: Blob }> {
  const { caseData, summary, roomCode } = params;
  const width = 1080;
  const height = 1350;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable.');
  }

  // Background gradient
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, '#070a12');
  bg.addColorStop(0.55, '#0f172a');
  bg.addColorStop(1, '#1c1118');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Decorative amber glow
  const glow = ctx.createRadialGradient(860, 140, 30, 860, 140, 420);
  glow.addColorStop(0, 'rgba(245, 158, 11, 0.22)');
  glow.addColorStop(1, 'rgba(245, 158, 11, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  // Outer card frame
  drawRoundedRect(ctx, 40, 40, width - 80, height - 80, 36);
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
  ctx.lineWidth = 3;
  ctx.stroke();

  // Header Brand
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#fbbf24';
  ctx.font = '900 54px Cairo, sans-serif';
  ctx.fillText('EBI', width - 88, 128);

  ctx.fillStyle = '#e2e8f0';
  ctx.font = '700 24px Cairo, sans-serif';
  ctx.fillText('Egyptian Bureau of Investigation', width - 88, 166);

  // Room & Seed pill on top-left
  drawRoundedRect(ctx, 84, 88, 300, 68, 18);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.fillStyle = '#fbbf24';
  ctx.font = '700 22px monospace';
  ctx.fillText(`ROOM ${roomCode} • ${caseData.seed}`, 106, 130);

  // Case Title & Banner
  ctx.textAlign = 'right';
  drawRoundedRect(ctx, 84, 200, width - 168, 180, 26);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#fca5a5';
  ctx.font = '700 22px Cairo, sans-serif';
  ctx.fillText(caseData.bannerText, width - 116, 246);

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 34px Cairo, sans-serif';
  const titleLines = wrapTextLines(ctx, caseData.title, width - 240);
  titleLines.forEach((line, idx) => {
    ctx.fillText(line, width - 116, 296 + idx * 44);
  });

  // Outcome Banner & Culprit Avatar
  const culprit = caseData.suspects.find((s) => s.id === summary.culpritId);
  const outcomeColor = summary.teamWon ? '#10b981' : '#ef4444';
  drawRoundedRect(ctx, 84, 408, width - 168, 156, 26);
  ctx.fillStyle = summary.teamWon
    ? 'rgba(16, 185, 129, 0.14)'
    : 'rgba(239, 68, 68, 0.14)';
  ctx.fill();
  ctx.strokeStyle = outcomeColor;
  ctx.lineWidth = 2.5;
  ctx.stroke();

  if (culprit) {
    const culpritImg = await loadImage(
      avatarSvgToDataUrl(culprit.avatar, 'shocked', 112),
    );
    if (culpritImg) {
      ctx.drawImage(culpritImg, 114, 430, 112, 112);
    }
  }

  ctx.textAlign = 'right';
  ctx.fillStyle = summary.teamWon ? '#6ee7b7' : '#fca5a5';
  ctx.font = '900 34px Cairo, sans-serif';
  ctx.fillText(
    summary.teamWon
      ? `كشفنا الجاني! (${summary.correctVotersCount}/${summary.eligibleVotersCount})`
      : `الجاني خدعنا المرة دي! (${summary.correctVotersCount}/${summary.eligibleVotersCount})`,
    width - 116,
    464,
  );

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 25px Cairo, sans-serif';
  ctx.fillText(`الجاني الحقيقي: ${summary.culpritName}`, width - 116, 506);
  ctx.fillStyle = '#fcd34d';
  ctx.font = '600 21px Cairo, sans-serif';
  ctx.fillText(`الحيلة: ${caseData.trickName}`, width - 116, 542);

  // Leaderboard Section
  ctx.fillStyle = '#fbbf24';
  ctx.font = '900 28px Cairo, sans-serif';
  ctx.fillText('لوحة ترتيب المحققين', width - 88, 616);

  const visibleEntries = summary.leaderboard.slice(0, 6);
  const avatarImages = await Promise.all(
    visibleEntries.map((entry) =>
      loadImage(avatarSvgToDataUrl(entry.avatar, entry.finalExpression, 76)),
    ),
  );

  visibleEntries.forEach((entry, idx) => {
    const rowY = 644 + idx * 96;
    drawRoundedRect(ctx, 84, rowY, width - 168, 82, 20);
    ctx.fillStyle =
      idx === 0 ? 'rgba(245, 158, 11, 0.16)' : 'rgba(15, 23, 42, 0.85)';
    ctx.fill();
    ctx.strokeStyle =
      idx === 0 ? 'rgba(251, 191, 36, 0.6)' : 'rgba(51, 65, 85, 0.7)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Rank & Avatar on right
    ctx.textAlign = 'right';
    ctx.fillStyle = idx === 0 ? '#fbbf24' : '#94a3b8';
    ctx.font = '900 26px Cairo, sans-serif';
    ctx.fillText(`#${entry.rank}`, width - 108, rowY + 50);

    const img = avatarImages[idx];
    if (img) {
      ctx.drawImage(img, width - 226, rowY + 9, 64, 64);
    }

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 25px Cairo, sans-serif';
    ctx.fillText(entry.playerName, width - 246, rowY + 40);

    ctx.fillStyle = entry.votedCorrectly
      ? '#6ee7b7'
      : entry.wasBlocked
        ? '#fcd34d'
        : '#fca5a5';
    ctx.font = '600 18px Cairo, sans-serif';
    const rawNet = entry.basePoints + entry.speedBonus - entry.hintPenalty;
    const penaltyText =
      entry.hintPenalty > 0
        ? ` • خصم -${entry.hintPenalty}${rawNet < 0 ? ' (الحد الأدنى 0)' : ''}`
        : '';
    const statusText = entry.wasBlocked
      ? 'محروم من التصويت'
      : entry.votedCorrectly
        ? `تصويت صح${entry.speedBonus > 0 ? ` (+${entry.speedBonus} سرعة)` : ''}${penaltyText}`
        : `تصويت خطأ${penaltyText}`;
    ctx.fillText(statusText, width - 246, rowY + 67);

    // Points on left
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fbbf24';
    ctx.font = '900 28px Cairo, sans-serif';
    ctx.fillText(formatArabicPoints(entry.totalPoints), 112, rowY + 50);
  });

  // Footer
  ctx.textAlign = 'center';
  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 22px Cairo, sans-serif';
  ctx.fillText(
    'العبوا ضد جاني الذكاء الاصطناعي على ebi-game-cyi2.vercel.app',
    width / 2,
    height - 74,
  );

  const dataUrl = canvas.toDataURL('image/png');
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Failed to export PNG blob.'));
    }, 'image/png');
  });

  return { dataUrl, blob };
}
