'use client';

import { useEffect } from 'react';
import { purgeLegacyEbiStorage } from '@/lib/security/storage-cleanup';

export function StorageSanitizer() {
  useEffect(() => {
    purgeLegacyEbiStorage();
  }, []);

  return null;
}
