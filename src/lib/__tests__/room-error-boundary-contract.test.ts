import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('F11 Batch 5: room-level error boundary contract', () => {
  it('src/app/room/[code]/error.tsx is a client component with single-retry sessionStorage guard and scoped local cleanup', () => {
    const filePath = path.join(
      process.cwd(),
      'src',
      'app',
      'room',
      '[code]',
      'error.tsx',
    );
    const content = fs.readFileSync(filePath, 'utf8');

    expect(content).toContain("'use client'");
    expect(content).toContain('reset');
    expect(content).toContain('sessionStorage');
    expect(content).toContain('rawCode');
    expect(content).not.toContain('localStorage.clear()');
    expect(content).not.toContain('حصل عطل مفاجئ في مكتب التحقيقات');
  });
});
