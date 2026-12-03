import { describe, expect, it } from 'vitest';
import {
  createMosaic, getBroadcastTargets, getSplitEdge, getTileBounds, moveTerminal, removeTile, splitTile
} from '../src/utils/terminalWorkspace';

const first = { sessionId: 'ssh' };
const second = { sessionId: 'local' };
const background = { sessionId: 'background' };

describe('Broadcast de terminales visibles', () => {
  it('replica desde cualquiera de las dos terminales sin repetir el origen ni incluir pestañas de fondo', () => {
    const layout = splitTile(first.sessionId, second.sessionId, first.sessionId, 'right');
    const bounds = getTileBounds(layout);
    const visible = [first, second, background].filter(({ sessionId }) => bounds.has(sessionId));

    expect(getBroadcastTargets(visible, [], first.sessionId, true)).toEqual([second]);
    expect(getBroadcastTargets(visible, [], second.sessionId, true)).toEqual([first]);
    expect(getBroadcastTargets(visible, [], background.sessionId, true)).toEqual([]);
  });

  it('respeta el interruptor general y la exclusión tanto de origen como de destino', () => {
    const visible = [first, second, background];
    expect(getBroadcastTargets(visible, [], first.sessionId, false)).toEqual([]);
    expect(getBroadcastTargets(visible, [first.sessionId], first.sessionId, true)).toEqual([]);
    expect(getBroadcastTargets(visible, [second.sessionId], first.sessionId, true)).toEqual([background]);
    expect(getBroadcastTargets([first], [], first.sessionId, true)).toEqual([]);
    expect(getBroadcastTargets([], [], first.sessionId, true)).toEqual([]);
  });
});

describe('Pestañas y mosaico', () => {
  it('respeta el borde de destino al dividir una terminal dentro del mosaico', () => {
    const rect = { left: 0, top: 0, width: 320, height: 160 } as DOMRect;
    expect(getSplitEdge(rect, 305, 80)).toBe('right');
    expect(getSplitEdge(rect, 15, 80)).toBe('left');
    expect(getSplitEdge(rect, 160, 8)).toBe('top');
    expect(getSplitEdge(rect, 160, 152)).toBe('bottom');

    const pair = splitTile('a', 'b', 'a', 'right');
    const tiles = getTileBounds(splitTile(pair, 'c', 'b', 'bottom'));

    expect(tiles.get('a')).toEqual({ x: 0, y: 0, width: 50, height: 100 });
    expect(tiles.get('b')).toEqual({ x: 50, y: 0, width: 50, height: 50 });
    expect(tiles.get('c')).toEqual({ x: 50, y: 50, width: 50, height: 50 });
  });

  it('mueve una terminal existente sin duplicarla y recupera espacio al cerrar otra', () => {
    const pair = splitTile('a', 'b', 'a', 'right');
    const moved = splitTile(pair, 'b', 'a', 'top');

    expect([...getTileBounds(moved).keys()]).toEqual(['b', 'a']);
    expect(getTileBounds(removeTile(moved, 'a')).get('b')).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });

  it('permite reordenar pestañas y abrir todas las sesiones en el mosaico', () => {
    const ids = ['a', 'b', 'c', 'd'];
    expect(moveTerminal(ids, 'c', 'a', true)).toEqual(['c', 'a', 'b', 'd']);
    const mosaic = getTileBounds(createMosaic(ids));

    expect([...mosaic.keys()]).toEqual(ids);
    expect(mosaic.get('d')).toEqual({ x: 50, y: 50, width: 50, height: 50 });
  });
});
