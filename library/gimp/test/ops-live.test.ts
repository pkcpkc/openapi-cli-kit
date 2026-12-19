import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gimpHandlers } from '../handlers.ts';
import { cli } from '../spec.ts';
import { halvesPng, hasGimp, pixel, readPng, runGimpCli, solidPng } from './support.ts';
import { buildSpec, runCli, type Io } from '../../../src/index.ts';

const spec = buildSpec(cli);

type Item = { name: string; path: string; visible: boolean; x: number; y: number; width: number; height: number; id: number; filters: string[]; mask?: { applyMask: boolean }; children?: Item[] };

const find = (items: Item[], name: string): Item | undefined => {
  for (const item of items) {
    if (item.name === name) return item;
    const found = item.children && find(item.children, name);
    if (found) return found;
  }
  return undefined;
};

describe.skipIf(!hasGimp)('gimp-cli operations (with GIMP)', () => {
  it('duplicates, replaces, crops, resizes, scales, moves, masks, renders and copies, alone and as one batch', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gimp-cli-ops-live-'));
    const file = (name: string) => path.join(directory, name);
    fs.writeFileSync(file('red.png'), solidPng(40, 20, [255, 0, 0, 255]));
    fs.writeFileSync(file('blue.png'), solidPng(16, 8, [0, 0, 255, 255]));
    fs.writeFileSync(file('green.png'), solidPng(40, 20, [0, 255, 0, 255]));
    fs.writeFileSync(file('half.png'), halvesPng(40, 20, 255, 0));
    const project = file('project.xcf');

    const command = async (argv: string[]) => {
      const result = await runGimpCli(gimpHandlers(), [...argv, '--json']);
      expect(result.code, result.err).toBe(0);
      return result.json();
    };
    const batch = async (ops: unknown[], out?: string) => {
      const sink = { out: '', err: '' };
      const io: Io = { stdout: (t) => void (sink.out += t), stderr: (t) => void (sink.err += t), readStdin: async () => JSON.stringify(ops), cwd: directory, env: {} };
      const code = await runCli(spec, gimpHandlers(), ['batch', project, ...(out ? ['--out', out] : []), '--json'], io);
      return { code, body: code === 0 ? JSON.parse(sink.out) : undefined, error: code === 0 ? undefined : JSON.parse(sink.err) };
    };
    const tree = async () => (await command(['layers', 'list', project])).layers as Item[];

    try {
      await command(['image', 'assemble', '--layer', file('red.png'), '--layer', file('blue.png'), '--out', project]);
      const listed = await command(['layers', 'list', project]);
      expect(listed.modified).toBe(fs.statSync(project).mtime.toISOString());
      const red = find(listed.layers, 'red')!;
      expect(red).toMatchObject({ id: expect.any(Number), filters: [] });

      // Single commands write the project onto itself
      await command(['layers', 'group-add', project, '--name', 'Asset', '--out', project]);
      await command(['layers', 'move', project, 'Root/red', '--to', 'Root/Asset', '--index', '0', '--out', project]);
      await command(['layers', 'group-add', project, '--parent', 'Root/Asset', '--name', 'history', '--index', '1', '--out', project]);

      // Clone, hide, then change: one batch
      const fixed = await batch([
        { op: 'layers-duplicate', layer: 'Root/Asset/red', to: 'Root/Asset/history', name: 'v1', hidden: true },
        { op: 'layers-replace', layer: 'Root/Asset/red', from: 'green.png' },
        { op: 'layers-mask-set', layer: 'Root/Asset/red', from: 'half.png' },
        { op: 'layers-render', layer: 'Root/Asset/red', out: 'cache/red.png' },
        { op: 'layers-render', layer: 'Root/Asset/history/v1', out: 'cache/v1.png' },
        { op: 'layers-mask-render', layer: 'Root/Asset/red', out: 'cache/mask.png' },
        { op: 'layers-list' },
      ], project);
      expect(fixed.code, JSON.stringify(fixed.error)).toBe(0);
      expect(fixed.body.results[0]).toEqual({ path: 'Root/Asset/history/v1' });
      expect(fixed.body.results[3]).toMatchObject({ x: 0, y: 0, width: 40, height: 20, file: file('cache/red.png') });
      const shown = readPng(file('cache/red.png'));
      expect(pixel(shown, 5, 5)).toEqual([0, 255, 0, 255]);
      expect(pixel(shown, 35, 5)[3]).toBe(0);
      expect(pixel(readPng(file('cache/v1.png')), 35, 5)).toEqual([255, 0, 0, 255]);
      const mask = readPng(file('cache/mask.png'));
      expect([pixel(mask, 5, 5)[0], pixel(mask, 35, 5)[0]]).toEqual([255, 0]);
      const listing = fixed.body.results[6].layers as Item[];
      expect(find(listing, 'v1')).toMatchObject({ visible: false });
      expect(find(listing, 'red')).toMatchObject({ visible: true, mask: { applyMask: true } });

      // A second mask multiplies in; invert and switch off
      fs.writeFileSync(file('left.png'), halvesPng(40, 20, 0, 255));
      await command(['layers', 'mask-set', project, 'Root/Asset/red', '--from', file('left.png'), '--multiply', '--out', project]);
      await command(['layers', 'mask-render', project, 'Root/Asset/red', '--out', file('both.png')]);
      const both = readPng(file('both.png'));
      expect([pixel(both, 5, 5)[0], pixel(both, 35, 5)[0]]).toEqual([0, 0]);
      await command(['layers', 'mask-set', project, 'Root/Asset/red', '--invert', '--enabled=false', '--out', project]);
      expect(find(await tree(), 'red')!.mask).toMatchObject({ applyMask: false });
      await command(['layers', 'mask-remove', project, 'Root/Asset/red', '--out', project]);
      expect(find(await tree(), 'red')!.mask).toBeUndefined();

      // Crop, pad, scale and move one layer
      const cropped = await command(['layers', 'crop', project, 'Root/Asset/red', '--rect', '10,5,20,10', '--out', project]);
      expect(cropped).toMatchObject({ path: 'Root/Asset/red', x: 10, y: 5, width: 20, height: 10 });
      const padded = await command(['layers', 'resize', project, 'Root/Asset/red', '--size', '30x20', '--at', '5,5', '--out', project]);
      expect(padded).toMatchObject({ x: 5, y: 0, width: 30, height: 20 });
      const scaled = await command(['layers', 'scale', project, 'Root/Asset/red', '--size', '15x10', '--out', project]);
      expect(scaled).toMatchObject({ x: 5, y: 0, width: 15, height: 10 });
      await command(['layers', 'set', project, 'Root/Asset', '--offset', '2,3', '--out', project]);
      expect(find(await tree(), 'red')).toMatchObject({ x: 7, y: 3 });
      const tight = await command(['layers', 'render', project, 'Root/Asset/red', '--out', file('tight.png')]);
      expect(tight).toMatchObject({ x: 7, y: 3, width: 15, height: 10 });
      expect(readPng(file('tight.png'))).toMatchObject({ width: 15, height: 10 });
      const whole = await command(['layers', 'render', project, 'Root/Asset/red', '--canvas', '--out', file('canvas.png')]);
      expect(whole).toMatchObject({ x: 0, y: 0, width: 40, height: 20 });

      // A group mask, applied: the group becomes one layer
      await command(['layers', 'mask-add', project, 'Root/Asset', '--type', 'white', '--out', project]);
      const applied = await command(['layers', 'mask-remove', project, 'Root/Asset', '--apply', '--out', file('applied.xcf')]);
      expect(applied.path).toBe('Root/Asset');

      // Copy a group, its hidden history with it, into another project
      await command(['image', 'import', file('blue.png'), '--out', file('library.xcf')]);
      const copied = await command(['layers', 'copy', project, 'Root/Asset', '--into', file('library.xcf'), '--group', 'Root', '--name', 'Copied']);
      expect(copied).toEqual({ path: 'Root/Copied', file: file('library.xcf') });
      const library = (await command(['layers', 'list', file('library.xcf')])).layers as Item[];
      expect(find(library, 'Copied')!.children!.map((c) => c.name)).toEqual(['red', 'history']);
      expect(find(library, 'v1')).toMatchObject({ visible: false });

      // The canvas grows without scaling: the layers keep their pixels, moved by --at
      const canvas = await command(['image', 'canvas', project, '--size', '60x30', '--at', '10,5', '--out', file('wide.xcf')]);
      expect(canvas).toMatchObject({ width: 60, height: 30 });
      expect(find(((await command(['layers', 'list', file('wide.xcf')])).layers as Item[]), 'red')).toMatchObject({ x: 17, y: 8, width: 15, height: 10 });

      // A failing batch leaves the project as it was and names the entry
      const before = fs.readFileSync(project);
      const failed = await batch([{ op: 'layers-hide', layer: 'Root/Asset' }, { op: 'layers-delete', layer: 'Root/Nothing' }], project);
      expect(failed.code).toBe(2);
      expect(failed.error).toMatchObject({ op: 1, status: 404 });
      expect(fs.readFileSync(project).equals(before)).toBe(true);
      expect(fs.readdirSync(directory).filter((n) => n.startsWith('.'))).toEqual([]);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 300_000);
});
