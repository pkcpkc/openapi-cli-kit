import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildSpec, CliError, commands, schemaProblems, type Command, type Handlers, type Parameter } from 'openapi-cli-kit';
import { batch, quotePython, type GimpRun } from './runtime.ts';
import { parsePair, parseRect, parseSize, requireFile } from './shared.ts';
import { cli } from './spec.ts';

/**
 * The operations on an open image that a single command and a `batch` entry both run: one Python function each
 * (`OPERATIONS` in `python/helpers.py`), checked and converted here first. `runOps()` loads the image once, runs them in
 * order and saves once; the files they write go to temporary names first and are put in place only when all succeeded.
 */

type Fields = Record<string, any>;

interface OpKind {
  /** Changes the image: it needs the project's --out. */
  writes: boolean;
  /** The project's --out must be an .xcf (the operation keeps editable layers). */
  xcf?: boolean;
  /** Fields that name files the operation writes besides the project (each written to a temporary name first). */
  outputs?: string[];
  /** Checks and converts the fields into what the Python function takes. */
  prepare?: (a: Fields) => Fields;
}

const layerName = (name: unknown, flag = '--name') => {
  if (typeof name !== 'string' || !name || name.includes('/')) throw new CliError(400, `${flag} must be a non-empty group name without /`);
};
const png = (file: string, flag = '--out') => {
  if (path.extname(file).toLowerCase() !== '.png') throw new CliError(400, `${flag} must be a .png file`);
};
const xcfFile = (file: string, flag: string) => {
  if (path.extname(file).toLowerCase() !== '.xcf') throw new CliError(400, `${flag} must be an .xcf file`);
};
const MASK_TYPES: Record<string, string> = { white: 'WHITE', black: 'BLACK', alpha: 'ALPHA', 'alpha-transfer': 'ALPHA_TRANSFER', copy: 'COPY' };

export const OPERATIONS: Record<string, OpKind> = {
  'layers-list': { writes: false },
  'layers-add': { writes: true, xcf: true, prepare: (a) => ((a.layer as string[]).forEach(requireFile), a) },
  'layers-set': {
    writes: true,
    xcf: true,
    prepare: (a) => {
      if (a.name === undefined && a.visible === undefined && a.opacity === undefined && a.offset === undefined && a.composite === undefined) {
        throw new CliError(400, 'Specify at least one of --name, --visible, --opacity, --offset or --composite');
      }
      return { ...a, ...(a.offset !== undefined ? { offset: parsePair(a.offset, '--offset') } : {}) };
    },
  },
  'layers-show': { writes: true, xcf: true },
  'layers-hide': { writes: true, xcf: true },
  'layers-mask-add': { writes: true, xcf: true, prepare: (a) => ({ ...a, type: MASK_TYPES[a.type] }) },
  'layers-group-add': { writes: true, xcf: true, prepare: (a) => (layerName(a.name), a) },
  'layers-move': { writes: true, xcf: true },
  'layers-group': { writes: true, xcf: true, prepare: (a) => (layerName(a.name), a) },
  'layers-merge': { writes: true, xcf: true },
  'layers-delete': { writes: true, xcf: true },
  'layers-duplicate': { writes: true, xcf: true },
  'layers-replace': {
    writes: true,
    xcf: true,
    prepare: (a) => (requireFile(a.from), { ...a, ...(a.at !== undefined ? { at: parsePair(a.at, '--at') } : {}) }),
  },
  'layers-scale': { writes: true, xcf: true, prepare: (a) => ({ ...a, size: parseSize(a.size) }) },
  'layers-crop': { writes: true, xcf: true, prepare: (a) => ({ ...a, rect: parseRect(a.rect) }) },
  'layers-resize': { writes: true, xcf: true, prepare: (a) => ({ ...a, size: parseSize(a.size), at: parsePair(a.at, '--at') }) },
  'layers-mask-set': {
    writes: true,
    xcf: true,
    prepare: (a) => {
      if (a.from === undefined && a.enabled === undefined && !a.invert) throw new CliError(400, 'Specify --from, --enabled or --invert');
      if (a.multiply && a.from === undefined) throw new CliError(400, '--multiply goes with --from');
      if (a.from !== undefined) requireFile(a.from);
      return a;
    },
  },
  'layers-mask-remove': { writes: true, xcf: true },
  'layers-render': { writes: false, outputs: ['out'], prepare: (a) => (png(a.out), a) },
  'layers-mask-render': { writes: false, outputs: ['out'], prepare: (a) => (png(a.out), a) },
  'layers-copy': {
    writes: false,
    outputs: ['save'],
    prepare: (a) => {
      requireFile(a.into);
      const save = a.out ?? a.into;
      xcfFile(save, a.out ? '--out' : '--into');
      const { out: _out, ...rest } = a;
      return { ...rest, save };
    },
  },
  'image-export': { writes: false, outputs: ['out'], prepare: (a) => ({ ...a, format: path.extname(a.out).slice(1).toUpperCase() }) },
  'image-effect': {
    writes: true,
    xcf: true,
    prepare: (a) => {
      if (a.preset !== 'grayscale' && a.amount === undefined) throw new CliError(400, `--amount is required for the ${a.preset} effect`);
      return a;
    },
  },
  'image-text-add': { writes: true, xcf: true, prepare: (a) => ({ ...a, at: parsePair(a.at, '--at') }) },
  'image-resize': { writes: true, prepare: (a) => ({ ...a, size: parseSize(a.size) }) },
  'image-crop': { writes: true, prepare: (a) => ({ ...a, rect: parseRect(a.rect) }) },
  'image-canvas': { writes: true, xcf: true, prepare: (a) => ({ ...a, size: parseSize(a.size), at: parsePair(a.at, '--at') }) },
  'image-transform': {
    writes: true,
    prepare: (a) => {
      if (a.rotate === undefined && a.flip === undefined) throw new CliError(400, 'Specify --rotate, --flip, or both');
      return a;
    },
  },
};

/** The operations a `batch` may hold: every one above (not `batch`, `script-run`, `pdb-*`, imports or bundles). */
export const BATCH_OPERATIONS = Object.keys(OPERATIONS);

export interface BatchEntry {
  op: string;
  [field: string]: unknown;
}

export interface OpsResult {
  /** The project file: the one saved, else the one read. */
  file: string;
  /** Its modification time after the run (ISO 8601, milliseconds): what a caller compares to notice edits made elsewhere. */
  modified: string;
  width: number;
  height: number;
  /** Number of layer and group items in the image after the run. */
  layers: number;
  /** One result per operation, in order. */
  results: Fields[];
}

const samePath = (a: string, b: string) =>
  process.platform === 'darwin' || process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);

/** A temporary name beside `file` with its extension (GIMP picks the format by it). */
const tempBeside = (file: string) => {
  const ext = path.extname(file);
  return path.join(path.dirname(file), `.${path.basename(file, ext)}.${crypto.randomBytes(4).toString('hex')}${ext}`);
};

/**
 * Runs operations on one image in one GIMP start: loads `file`, runs `entries` in order, saves to `save` (may be `file`)
 * when given. Every file is written under a temporary name and renamed once all succeeded, so a failure changes nothing.
 * A failure's error names the operation (`detail.op`) when `batch` is set.
 */
export async function runOps(run: GimpRun, file: string, entries: BatchEntry[], options: { save?: string; xcf?: boolean; batch?: boolean } = {}): Promise<OpsResult> {
  requireFile(file);
  const temps: Array<{ temp: string; final: string }> = [];
  const place = (final: string) => {
    if (samePath(final, file) && !(options.save && samePath(final, options.save))) throw new CliError(400, `${final} is the image being read: write it with --out instead`);
    if (temps.some((t) => samePath(t.final, final))) throw new CliError(400, `${final} is written twice`);
    fs.mkdirSync(path.dirname(final), { recursive: true });
    const temp = tempBeside(final);
    temps.push({ temp, final });
    return temp;
  };
  const failAt = (index: number, error: unknown): never => {
    const failure = error instanceof CliError ? error : new CliError(500, String(error));
    if (!options.batch) throw failure;
    throw new CliError(failure.status, `ops[${index}] ${entries[index]?.op}: ${failure.message}`, failure.hint, { ...failure.detail, op: index });
  };

  const finals: Array<string | undefined> = [];
  const prepared = entries.map((entry, index) => {
    try {
      const kind = OPERATIONS[entry.op];
      if (!kind) throw new CliError(400, `Unknown operation ${entry.op}`);
      if (kind.writes && !options.save) throw new CliError(400, `${entry.op} changes the image: give --out to save it`);
      const a = kind.prepare ? kind.prepare({ ...entry }) : { ...entry };
      for (const key of kind.outputs ?? []) {
        const final = path.resolve(a[key] as string);
        if (options.save && samePath(final, options.save)) throw new CliError(400, `${final} is the project's --out`);
        finals[index] = final;
        a[key] = place(final);
      }
      return a;
    } catch (error) {
      return failAt(index, error);
    }
  });
  if (options.save) {
    if (options.xcf && path.extname(options.save).toLowerCase() !== '.xcf') throw new CliError(400, 'This operation preserves editable layers and requires an .xcf output path');
    place(path.resolve(options.save));
  }
  const saveTemp = options.save ? temps.at(-1)!.temp : undefined;

  const action = `SOURCE = ${quotePython(file)}
OPS = json.loads(${quotePython(JSON.stringify(prepared))})
image = load_image(SOURCE)
results = run_operations(image, OPS)
${saveTemp ? `save_image(image, ${quotePython(saveTemp)})\n` : ''}emit({"width": image.get_width(), "height": image.get_height(), "layers": len(all_layers(image.get_layers())), "results": results})`;

  let body: Record<string, unknown>;
  try {
    body = await batch(run, action);
    const missing = temps.find((t) => !fs.existsSync(t.temp));
    if (missing) throw new CliError(500, `GIMP did not write ${missing.final}`);
  } catch (error) {
    for (const { temp } of temps) fs.rmSync(temp, { force: true });
    const op = error instanceof CliError ? error.detail?.op : undefined;
    if (typeof op === 'number') failAt(op, new CliError((error as CliError).status, (error as CliError).message, (error as CliError).hint));
    throw error;
  }
  for (const { temp, final } of temps) fs.renameSync(temp, final);

  const project = options.save ? path.resolve(options.save) : file;
  const modified = fs.statSync(project).mtime.toISOString();
  const results = ((body.results as Fields[] | undefined) ?? []).map((result, index) => {
    if (entries[index]?.op === 'layers-list') return { ...result, file, modified };
    return finals[index] ? { ...result, file: finals[index] } : result;
  });
  return { file: project, modified, width: body.width as number, height: body.height as number, layers: body.layers as number, results };
}

const flagKey = (p: Parameter) => p.name.replace(/^-+/, '');

/** The commands of the CLI, by operation id. */
const COMMANDS = new Map<string, Command>(commands(buildSpec(cli)).map((c) => [c.op.operationId, c]));

/** The fields an operation takes in a batch: its arguments and flags without the image, `--json` and the project's `--out`. */
function batchFields(op: string): Parameter[] {
  const command = COMMANDS.get(op)!;
  const kind = OPERATIONS[op];
  return [
    ...command.positionals.filter((p) => p.name !== 'image'),
    ...command.flags.filter((f) => flagKey(f) !== 'json' && !(kind.writes && flagKey(f) === 'out')),
  ];
}

/** One `batch` entry checked against its operation's own schema, its paths made absolute and its defaults filled in. */
export function batchEntry(raw: unknown, index: number, cwd: string): BatchEntry {
  const at = `ops[${index}]`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CliError(400, `${at} must be an object with an "op"`, undefined, { op: index });
  const { op, ...fields } = raw as Record<string, unknown>;
  if (typeof op !== 'string' || !OPERATIONS[op]) {
    throw new CliError(400, `${at}: ${JSON.stringify(op)} cannot run in a batch`, `One of: ${BATCH_OPERATIONS.join(', ')}`, { op: index });
  }
  const params = batchFields(op);
  const names = params.map(flagKey);
  const unknown = Object.keys(fields).filter((name) => !names.includes(name));
  if (unknown.length) throw new CliError(400, `${at}: ${op} has no field ${unknown.map((n) => `"${n}"`).join(', ')}`, `Its fields: ${names.join(', ') || '(none)'}`, { op: index });
  const entry: BatchEntry = { op };
  for (const param of params) {
    const key = flagKey(param);
    let value = fields[key];
    if (value === undefined) {
      if (param.required) throw new CliError(400, `${at}: ${op} needs "${key}"`, undefined, { op: index });
      if (param.schema.default !== undefined) entry[key] = param.schema.default;
      continue;
    }
    const problems = schemaProblems(value, param.schema, `${at}.${key}`);
    if (problems.length) throw new CliError(400, problems.join('; '), undefined, { op: index });
    const resolve = (v: unknown) => (typeof v === 'string' ? path.resolve(cwd, v) : v);
    if (param.schema.format === 'path') value = resolve(value);
    else if (param.schema.type === 'array' && param.schema.items?.format === 'path') value = (value as unknown[]).map(resolve);
    entry[key] = value;
  }
  return entry;
}

/** The single commands of the operations: each a batch of one. */
export function opHandlers(run: GimpRun): Handlers {
  const handlers: Handlers = {};
  for (const [id, kind] of Object.entries(OPERATIONS)) {
    handlers[id] = async ({ args, flags }) => {
      const { image, ...a } = { ...args, ...flags } as Fields;
      delete a.json;
      const out = kind.writes ? (a.out as string) : undefined;
      if (kind.writes) delete a.out;
      const result = await runOps(run, image, [{ op: id, ...a }], { save: out, xcf: kind.xcf });
      const [first] = result.results;
      if (!kind.writes) return { body: first };
      const format = path.extname(result.file).slice(1).toUpperCase();
      return { body: { file: result.file, width: result.width, height: result.height, format, layers: result.layers, ...first } };
    };
  }
  return handlers;
}

/** `batch`: the operations of `--ops` (or stdin) on one load and one save. */
export function batchHandlers(run: GimpRun): Handlers {
  return {
    batch: async ({ args, flags, body, io }) => {
      let list: unknown = body;
      if (flags.ops !== undefined) {
        requireFile(flags.ops);
        try {
          list = JSON.parse(fs.readFileSync(flags.ops, 'utf8'));
        } catch (error) {
          throw new CliError(400, `--ops is not valid JSON: ${(error as Error).message}`);
        }
      }
      if (!Array.isArray(list) || !list.length) throw new CliError(400, 'Give the operations as a non-empty JSON array (--ops FILE, or on stdin)');
      if (flags.out !== undefined) xcfFile(flags.out, '--out');
      const entries = list.map((raw, index) => batchEntry(raw, index, io.cwd));
      const result = await runOps(run, args.image, entries, { save: flags.out, batch: true });
      return { body: result };
    },
  };
}
