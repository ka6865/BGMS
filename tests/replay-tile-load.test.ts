import { describe, expect, it, vi } from 'vitest';
import { loadReplayTile, shouldUseSingleTileFallback } from '@/lib/replay/tile-load';

describe('shouldUseSingleTileFallback', () => {
  it('고해상도 타일 중 하나라도 누락되면 단일 타일 폴백을 사용한다', () => {
    expect(shouldUseSingleTileFallback(15, 16)).toBe(true);
  });

  it('모든 고해상도 타일이 로드되면 폴백을 사용하지 않는다', () => {
    expect(shouldUseSingleTileFallback(16, 16)).toBe(false);
  });
});

it('응답 없는 지도 요청을 중단해 대체 지도를 로드할 수 있다', async () => {
  vi.useFakeTimers();
  const removeAttribute = vi.fn();
  vi.stubGlobal('Image', class { removeAttribute = removeAttribute; });
  try {
    const tile = loadReplayTile('/tile.jpg');
    await vi.advanceTimersByTimeAsync(8000);
    expect(await tile).toBeNull();
    expect(removeAttribute).toHaveBeenCalledWith('src');
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
