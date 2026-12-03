export type SplitEdge = 'left' | 'right' | 'top' | 'bottom';

export function moveTerminal(ids: string[], source: string, target: string, before: boolean) {
  if (source === target || !ids.includes(target)) return ids;
  const remaining = ids.filter((id) => id !== source);
  const index = remaining.indexOf(target) + (before ? 0 : 1);
  return [...remaining.slice(0, index), source, ...remaining.slice(index)];
}

export function getSplitEdge(rect: DOMRect, x: number, y: number): SplitEdge {
  const horizontal = (x - rect.left) / rect.width - 0.5;
  const vertical = (y - rect.top) / rect.height - 0.5;
  if (Math.abs(horizontal) >= Math.abs(vertical)) return horizontal < 0 ? 'left' : 'right';
  return vertical < 0 ? 'top' : 'bottom';
}

export function getBroadcastTargets<T extends { sessionId: string }>(
  visibleTiles: T[],
  excludedIds: string[],
  sourceId: string,
  broadcastEnabled: boolean,
): T[] {
  if (!broadcastEnabled || excludedIds.includes(sourceId) ||
      !visibleTiles.some(({ sessionId }) => sessionId === sourceId)) return [];

  return visibleTiles.filter(({ sessionId }) => sessionId !== sourceId && !excludedIds.includes(sessionId));
}

export type TerminalSplit = string | {
  axis: 'horizontal' | 'vertical';
  first: TerminalSplit;
  second: TerminalSplit;
  ratio: number;
};

export function removeTile(layout: TerminalSplit, id: string): TerminalSplit | null {
  if (typeof layout === 'string') return layout === id ? null : layout;

  const first = removeTile(layout.first, id);
  const second = removeTile(layout.second, id);
  if (!first || !second) return first ?? second;
  return { ...layout, first, second };
}

export function splitTile(layout: TerminalSplit, source: string, target: string, edge: SplitEdge): TerminalSplit {
  const before = edge === 'left' || edge === 'top';
  const split: TerminalSplit = {
    axis: edge === 'left' || edge === 'right' ? 'horizontal' : 'vertical',
    first: before ? source : target,
    second: before ? target : source,
    ratio: 0.5
  };

  function replaceTarget(tile: TerminalSplit): TerminalSplit {
    if (typeof tile === 'string') return tile === target ? split : tile;
    return { ...tile, first: replaceTarget(tile.first), second: replaceTarget(tile.second) };
  }

  return replaceTarget(removeTile(layout, source) ?? target);
}

function joinTiles(tiles: TerminalSplit[], axis: 'horizontal' | 'vertical'): TerminalSplit {
  const [first, ...rest] = tiles;
  return rest.length ? { axis, first, second: joinTiles(rest, axis), ratio: 1 / tiles.length } : first;
}

export function createMosaic(ids: string[]): TerminalSplit | null {
  if (!ids.length) return null;
  const columns = ids.length === 4 ? 2 : 3;
  const rows: TerminalSplit[] = [];
  for (let index = 0; index < ids.length; index += columns) {
    rows.push(joinTiles(ids.slice(index, index + columns), 'horizontal'));
  }
  return joinTiles(rows, 'vertical');
}

type TileBounds = { x: number; y: number; width: number; height: number };

export function getTileBounds(layout: TerminalSplit | null) {
  const tiles = new Map<string, TileBounds>();
  function visit(tile: TerminalSplit, { x, y, width, height }: TileBounds) {
    if (typeof tile === 'string') {
      tiles.set(tile, { x, y, width, height });
    } else if (tile.axis === 'horizontal') {
      const firstWidth = width * tile.ratio;
      visit(tile.first, { x, y, width: firstWidth, height });
      visit(tile.second, { x: x + firstWidth, y, width: width - firstWidth, height });
    } else {
      const firstHeight = height * tile.ratio;
      visit(tile.first, { x, y, width, height: firstHeight });
      visit(tile.second, { x, y: y + firstHeight, width, height: height - firstHeight });
    }
  }
  if (layout) visit(layout, { x: 0, y: 0, width: 100, height: 100 });
  return tiles;
}
