import { describe, expect, it } from 'vitest';
import { readStartupView, writeStartupView } from './startup-view';

function memoryStorage(initial?: string) {
  let value = initial ?? null;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => { value = next; },
  };
}

describe('startup view', () => {
  it('restores the last profile and section and ignores malformed or unsupported values', () => {
    const storage = memoryStorage();
    writeStartupView({ profile: 'project', section: 'models3d' }, storage);
    expect(readStartupView(storage)).toEqual({ profile: 'project', section: 'models3d' });
    expect(readStartupView(memoryStorage('{broken'))).toBeNull();
    expect(readStartupView(memoryStorage(JSON.stringify({ profile: 'personal', section: 'unknown' })))).toBeNull();
  });

  it('treats unavailable storage as an optional preference', () => {
    expect(readStartupView(null)).toBeNull();
    expect(() => writeStartupView({ profile: 'personal', section: 'mirror' }, null)).not.toThrow();
  });
});
