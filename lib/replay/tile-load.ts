export function shouldUseSingleTileFallback(loadedTiles: number, expectedTiles: number): boolean {
  return loadedTiles !== expectedTiles;
}

export function loadReplayTile(url: string): Promise<HTMLImageElement | null> {
  return new Promise(resolve => {
    const img = new Image();
    const finish = (loaded: boolean) => {
      clearTimeout(timer);
      img.onload = img.onerror = null;
      if (!loaded) img.removeAttribute("src");
      resolve(loaded ? img : null);
    };
    const timer = setTimeout(() => finish(false), 8000);
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = url;
  });
}
