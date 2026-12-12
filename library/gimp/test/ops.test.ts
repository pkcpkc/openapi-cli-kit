import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gimpHandlers } from '../handlers.ts';
import { BATCH_OPERATIONS } from '../ops.ts';
import { cli } from '../spec.ts';
import { fakeGimp, opsAnswer, runGimpCli, scriptOps } from './support.ts';
import { buildSpec, runCli, type Io } from '../../../src/index.ts';

const spec = buildSpec(cli);

/** Runs gimp-cli with `stdin` piped in. */
async function withStdin(handlers: ReturnType<typeof gimpHandlers>, argv: string[], stdin: string, cwd = process.cwd()) {
  const sink = { out: '', err: '' };
  const io: Io = { stdout: (t) => void (sink.out += t), stderr: (t) => void (sink.err += t), readStdin: async () => stdin, cwd, env: {} };
  const code = await runCli(spec, handlers, argv, io);
  return { code, ...sink };
}

function project() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gimp-cli-ops-'));
  const file = path.join(directory, 'project.xcf');
  fs.writeFileSync(file, 'project');
  return { directory, file, done: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

describe('gimp-cli batch', () => {
  it('runs every entry in one GIMP start, checked, with paths made absolute and defaults filled in', async () => {
    const { directory, file, done } = project();
    fs.writeFileSync(path.join(directory, 'fix.png'), 'png');
    const ops = [
      { op: 'layers-duplicate', layer: 'Root/A', to: 'Root/A/history', name: 'v1', hidden: true },
      { op: 'layers-replace', layer: 'Root/A/image', from: 'fix.png' },
      { op: 'layers-render', layer: 'Root/A/image', out: 'cache/a.png' },
      { op: 'layers-list' },
    ];
    const { fake, calls } = fakeGimp((script) => {
      expect(scriptOps(script)).toEqual([
        { op: 'layers-duplicate', layer: 'Root/A', to: 'Root/A/history', name: 'v1', hidden: true },
        { op: 'layers-replace', layer: 'Root/A/image', from: path.join(directory, 'fix.png') },
        { op: 'layers-render', layer: 'Root/A/image', out: expect.stringMatching(/cache\/\.a\.[0-9a-f]{8}\.png$/) },
        { op: 'layers-list' },
      ]);
      expect(script).toMatch(/save_image\(image, ".*\/\.project\.[0-9a-f]{8}\.xcf"\)/);
      return opsAnswer([{ path: 'Root/A copy' }, { path: 'Root/A/image', x: 0, y: 0, width: 20, height: 10 }, { x: 0, y: 0, width: 20, height: 10 }, { width: 20, height: 10, layers: [] }]);
    });
    const result = await withStdin(gimpHandlers(fake), ['batch', file, '--out', file, '--json'], JSON.stringify(ops), directory);
    expect(result.code, result.err).toBe(0);
    const body = JSON.parse(result.out);
    expect(calls).toHaveLength(1);
    expect(body).toMatchObject({ file, width: 20, height: 10, layers: 2 });
    expect(body.modified).toBe(fs.statSync(file).mtime.toISOString());
    expect(body.results[2]).toEqual({ x: 0, y: 0, width: 20, height: 10, file: path.join(directory, 'cache', 'a.png') });
    expect(body.results[3]).toMatchObject({ file, modified: expect.any(String) });
    // Written under temporary names, then put in place
    expect(fs.readFileSync(file, 'utf8')).toBe('written by GIMP');
    expect(fs.existsSync(path.join(directory, 'cache', 'a.png'))).toBe(true);
    expect(fs.readdirSync(directory).filter((n) => n.startsWith('.'))).toEqual([]);
    done();
  });

  it('reads the operations from --ops too', async () => {
    const { directory, file, done } = project();
    const opsFile = path.join(directory, 'ops.json');
    fs.writeFileSync(opsFile, JSON.stringify([{ op: 'layers-list' }]));
    const { fake } = fakeGimp(() => opsAnswer([{ layers: [] }]));
    const result = await runGimpCli(gimpHandlers(fake), ['batch', file, '--ops', opsFile, '--json']);
    expect(result.code, result.err).toBe(0);
    expect(result.json().results).toHaveLength(1);
    done();
  });

  it.each([
    ['an entry that is not an object', [1], /ops\[0\] must be an object/],
    ['an operation that cannot run in a batch', [{ op: 'script-run', script: 'x.py' }], /"script-run" cannot run in a batch/],
    ['batch inside a batch', [{ op: 'batch' }], /"batch" cannot run in a batch/],
    ['a field the operation does not have', [{ op: 'layers-hide', layer: 'Root/A', out: 'x.xcf' }], /layers-hide has no field "out"/],
    ['a missing argument', [{ op: 'layers-hide' }], /layers-hide needs "layer"/],
    ['a value of the wrong type', [{ op: 'layers-duplicate', layer: 'Root/A', index: 'top' }], /ops\[0\]\.index: must be an integer/],
    ['a value its operation refuses', [{ op: 'layers-set', layer: 'Root/A' }], /ops\[0\] layers-set: Specify at least one/],
    ['an empty list', [], /non-empty JSON array/],
  ])('refuses %s before GIMP starts', async (_name, ops, message) => {
    const { file, done } = project();
    const { fake, calls } = fakeGimp();
    const result = await withStdin(gimpHandlers(fake), ['batch', file, '--out', file, '--json'], JSON.stringify(ops));
    expect(result.code).toBe(1);
    expect(JSON.parse(result.err).error).toMatch(message);
    expect(calls).toHaveLength(0);
    done();
  });

  it('refuses a change without --out: without it the batch only reads', async () => {
    const { file, done } = project();
    const { fake, calls } = fakeGimp();
    const result = await withStdin(gimpHandlers(fake), ['batch', file, '--json'], JSON.stringify([{ op: 'layers-list' }, { op: 'layers-hide', layer: 'Root/A' }]));
    expect(result.code).toBe(1);
    expect(JSON.parse(result.err)).toMatchObject({ error: expect.stringMatching(/ops\[1\] layers-hide: .*give --out/), op: 1 });
    expect(calls).toHaveLength(0);
    done();
  });

  it('refuses a render onto the project or the same file twice', async () => {
    const { directory, file, done } = project();
    const { fake } = fakeGimp();
    const onto = await withStdin(gimpHandlers(fake), ['batch', file, '--json'], JSON.stringify([{ op: 'image-export', out: file }]));
    expect(JSON.parse(onto.err).error).toMatch(/is the image being read/);
    const twice = await withStdin(gimpHandlers(fake), ['batch', file, '--json'], JSON.stringify([
      { op: 'layers-render', layer: 'Root/A', out: path.join(directory, 'a.png') },
      { op: 'layers-render', layer: 'Root/B', out: path.join(directory, 'a.png') },
    ]));
    expect(JSON.parse(twice.err)).toMatchObject({ error: expect.stringMatching(/written twice/), op: 1 });
    done();
  });

  it('writes nothing when an operation fails in GIMP, and names it', async () => {
    const { directory, file, done } = project();
    const fake = fakeGimp(() => ({ _status: 404, _error: 'No layer/group at path Root/B', _op: 1 })).fake;
    const result = await withStdin(gimpHandlers(fake), ['batch', file, '--out', file, '--json'], JSON.stringify([
      { op: 'layers-render', layer: 'Root/A', out: path.join(directory, 'a.png') },
      { op: 'layers-hide', layer: 'Root/B' },
    ]));
    expect(result.code).toBe(2);
    expect(JSON.parse(result.err)).toMatchObject({ error: 'ops[1] layers-hide: No layer/group at path Root/B', status: 404, op: 1 });
    expect(fs.readFileSync(file, 'utf8')).toBe('project');
    expect(fs.readdirSync(directory)).toEqual(['project.xcf']);
    done();
  });

  it('wants an .xcf project --out', async () => {
    const { file, done } = project();
    const result = await withStdin(gimpHandlers(fakeGimp().fake), ['batch', file, '--out', file.replace('.xcf', '.png')], JSON.stringify([{ op: 'layers-list' }]));
    expect(result.err).toMatch(/--out must be an \.xcf file/);
    done();
  });

  it('allows every typed image and layer operation, and none of the others', () => {
    const ids = cli.ops.map((op) => op.id);
    for (const id of BATCH_OPERATIONS) expect(ids).toContain(id);
    for (const id of ['batch', 'script-run', 'pdb-list', 'pdb-info', 'pdb-dump', 'image-import', 'image-assemble', 'layers-export', 'layers-import']) expect(BATCH_OPERATIONS).not.toContain(id);
  });
});

describe('gimp-cli single operation commands', () => {
  it('may write the project onto itself, through a temporary file', async () => {
    const { directory, file, done } = project();
    const { fake } = fakeGimp((script) => {
      expect(scriptOps(script)).toEqual([{ op: 'layers-set', layer: 'Root/A', offset: [4, -2] }]);
      return opsAnswer([{ path: 'Root/A' }]);
    });
    const result = await runGimpCli(gimpHandlers(fake), ['layers', 'set', file, 'Root/A', '--offset', '4,-2', '--out', file, '--json']);
    expect(result.code, result.err).toBe(0);
    expect(result.json()).toEqual({ file, width: 20, height: 10, format: 'XCF', layers: 2, path: 'Root/A' });
    expect(fs.readdirSync(directory)).toEqual(['project.xcf']);
    done();
  });

  it('checks each command’s own rules', async () => {
    const { directory, file, done } = project();
    const run = (argv: string[]) => runGimpCli(gimpHandlers(fakeGimp().fake), [...argv, '--json']);
    expect((await run(['layers', 'mask-set', file, 'Root/A', '--out', file])).err).toMatch(/Specify --from, --enabled or --invert/);
    expect((await run(['layers', 'mask-set', file, 'Root/A', '--multiply', '--invert', '--out', file])).err).toMatch(/--multiply goes with --from/);
    expect((await run(['layers', 'render', file, 'Root/A', '--out', path.join(directory, 'a.jpg')])).err).toMatch(/must be a \.png/);
    expect((await run(['layers', 'replace', file, 'Root/A', '--from', path.join(directory, 'none.png'), '--out', file])).code).toBe(2);
    expect((await run(['layers', 'copy', file, 'Root/A', '--into', file.replace('project', 'missing')])).code).toBe(2);
    const other = path.join(directory, 'other.xcf');
    fs.writeFileSync(other, 'other');
    expect((await run(['layers', 'copy', file, 'Root/A', '--into', other, '--out', path.join(directory, 'x.png')])).err).toMatch(/--out must be an \.xcf/);
    done();
  });

  it('copies into another project, written in place of it unless --out names another', async () => {
    const { directory, file, done } = project();
    const other = path.join(directory, 'library.xcf');
    fs.writeFileSync(other, 'library');
    const { fake } = fakeGimp((script) => {
      expect(scriptOps(script)).toEqual([{ op: 'layers-copy', layer: 'Root/A', into: other, group: 'Root', index: 0, save: expect.stringMatching(/\/\.library\.[0-9a-f]{8}\.xcf$/) }]);
      return opsAnswer([{ path: 'Root/A' }]);
    });
    const result = await runGimpCli(gimpHandlers(fake), ['layers', 'copy', file, 'Root/A', '--into', other, '--group', 'Root', '--json']);
    expect(result.code, result.err).toBe(0);
    expect(result.json()).toEqual({ path: 'Root/A', file: other });
    expect(fs.readFileSync(file, 'utf8')).toBe('project');
    expect(fs.readFileSync(other, 'utf8')).toBe('written by GIMP');
    done();
  });
});
