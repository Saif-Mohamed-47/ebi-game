import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { USER_MESSAGES } from '@/lib/errors/user-messages';

const TARGET_FILES = [
  'src/app/api/rooms/route.ts',
  'src/app/api/cases/generate/route.ts',
  'src/lib/realtime/room-sync.ts',
  'src/components/room/RoomLobby.tsx',
  'src/components/case/CaseBriefingPanel.tsx',
];

describe('F8 Batch 4: USER_MESSAGES single source of truth', () => {
  it('every USER_MESSAGES value is a non-empty Arabic string', () => {
    for (const [key, val] of Object.entries(USER_MESSAGES)) {
      expect(typeof val, key).toBe('string');
      expect(val.trim().length, key).toBeGreaterThan(0);
      expect(val, key).toMatch(/[\u0600-\u06FF]/);
    }
  });

  it('none of the USER_MESSAGES strings are duplicated inline outside user-messages.ts', () => {
    const repoRoot = process.cwd();
    const messageValues = Object.values(USER_MESSAGES);
    for (const relPath of TARGET_FILES) {
      const content = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
      for (const msg of messageValues) {
        expect(content, `${relPath} should not inline "${msg}"`).not.toContain(
          msg,
        );
      }
    }
  });
});
