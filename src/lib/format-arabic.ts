/**
 * Arabic count-noun agreement helpers (التمييز والجمع للأعداد في العربية).
 * Ensures UI strings like "7 نقاط" never render awkwardly as "7 نقطة".
 */
export function getArabicPointsUnit(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const mod100 = abs % 100;
  if (abs === 2) return 'نقطتين';
  if (mod100 >= 3 && mod100 <= 10) return 'نقاط';
  return 'نقطة';
}

export function getArabicPointsLabelOnly(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const mod100 = abs % 100;
  if (abs === 2) return 'نقطتان';
  if (mod100 >= 3 && mod100 <= 10) return 'نقاط';
  return 'نقطة';
}

export function formatArabicPoints(count: number): string {
  const num = Math.trunc(count);
  return `${num} ${getArabicPointsUnit(num)}`;
}

export function formatArabicClues(count: number): string {
  const num = Math.trunc(count);
  const abs = Math.abs(num);
  const mod100 = abs % 100;
  if (abs === 1) return 'دليل واحد';
  if (abs === 2) return 'دليلان';
  if (mod100 >= 3 && mod100 <= 10) return `${num} أدلة`;
  return `${num} دليل`;
}
