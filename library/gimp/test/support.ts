import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { gimpHandlers, resolveGimpBinary, type GimpRun } from '../handlers.ts';
import { cli } from '../spec.ts';
import { buildSpec, runCli, type Io, type Handlers } from '../../../src/index.ts';

const spec = buildSpec(cli);

export async function runGimpCli(handlers: Handlers, argv: string[]) {
  const sink = { out: '', err: '' };
  const io: Io = { stdout: (text) => void (sink.out += text), stderr: (text) => void (sink.err += text), readStdin: async () => null, cwd: process.cwd(), env: {} };
  const code = await runCli(spec, handlers, argv, io);
  return { code, ...sink, json: () => JSON.parse(sink.out) };
}

export function fakeGimp(answer: (script: string) => Record<string, unknown> = () => ({})) {
  const calls: string[][] = [];
  const fake: GimpRun = async (args) => {
    calls.push(args);
    const expression = args[args.indexOf('-b') + 1];
    const match = /^exec\(open\(("(?:[^"\\]|\\.)*"), encoding="utf-8"\)\.read\(\)\)$/.exec(expression);
    if (!match) throw new Error(`Unexpected batch expression: ${expression}`);
    const script = fs.readFileSync(JSON.parse(match[1]) as string, 'utf8');
    const output = /^OUTPUT = (.+)$/m.exec(script);
    if (!output) throw new Error('Batch script has no response path');
    if (!script.includes('with open(HELPERS')) throw new Error('Batch script does not load the Python helper module');
    fs.writeFileSync(JSON.parse(output[1]) as string, JSON.stringify(answer(script)));
    // What `runOps()` has GIMP write under temporary names (`.<name>.<8 hex>.<ext>`): as GIMP would
    for (const file of new Set(script.match(/\/[^"\\\n]*\/\.[^"\\/\n]+\.[0-9a-f]{8}\.[A-Za-z0-9]+/g) ?? [])) fs.writeFileSync(file, 'written by GIMP');
    const dump = /dump_to_file\(file\)/.test(script) && /file = Gio\.File\.new_for_path\(("(?:[^"\\]|\\.)*")\)/.exec(script);
    if (dump) fs.writeFileSync(JSON.parse(dump[1]) as string, 'local PDB dump');
    return { code: 0, stdout: '', stderr: '' };
  };
  return { fake, calls };
}

/** The operations a `runOps()` script hands to GIMP (`OPS = json.loads(...)`). */
export function scriptOps(script: string): Array<Record<string, unknown>> {
  const line = /^\s*OPS = json\.loads\((.+)\)$/m.exec(script);
  if (!line) throw new Error('Not an operations script');
  return JSON.parse(JSON.parse(line[1]) as string) as Array<Record<string, unknown>>;
}

/** What GIMP answers to a `runOps()` script: the image after it and one result per operation. */
export const opsAnswer = (results: Array<Record<string, unknown>>, image = { width: 20, height: 10, layers: 2 }) => ({ ...image, results });

export const hasGimp = (() => {
  try {
    execFileSync(resolveGimpBinary(), ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

export function solidPng(width: number, height: number, rgba: [number, number, number, number]): Buffer {
  const crc32 = (buffer: Buffer): number => {
    let crc = 0xffffffff;
    for (const byte of buffer) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const name = Buffer.from(type, 'ascii');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
    return Buffer.concat([length, name, data, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const row = Buffer.from([0, ...Array.from({ length: width }, () => rgba).flat()]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A PNG's size and pixels as RGBA bytes (8-bit grey, grey+alpha, RGB or RGBA, not interlaced): enough for GIMP's exports. */
export function readPng(file: string): { width: number; height: number; rgba: Uint8Array } {
  const data = fs.readFileSync(file);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let depth = 8;
  const idat: Buffer[] = [];
  while (offset < data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.toString('ascii', offset + 4, offset + 8);
    const body = data.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      colorType = body[9];
    } else if (type === 'IDAT') idat.push(body);
    offset += length + 12;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType as 0 | 2 | 4 | 6];
  if (!channels) throw new Error(`Unsupported PNG colour type ${colorType}`);
  const bytes = depth / 8;
  const stride = width * channels * bytes;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const pixels = Buffer.alloc(stride * height);
  const bpp = channels * bytes;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const value = raw[y * (stride + 1) + 1 + x];
      const left = x >= bpp ? pixels[y * stride + x - bpp] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const corner = x >= bpp && y > 0 ? pixels[(y - 1) * stride + x - bpp] : 0;
      const paeth = () => {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        return a <= b && a <= c ? left : b <= c ? up : corner;
      };
      const predicted = [0, left, up, (left + up) >> 1, paeth()][filter];
      pixels[y * stride + x] = (value + predicted) & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const at = (c: number) => pixels[(i * channels + c) * bytes];
    const [r, g, b, a] = channels === 1 ? [at(0), at(0), at(0), 255] : channels === 2 ? [at(0), at(0), at(0), at(1)] : channels === 3 ? [at(0), at(1), at(2), 255] : [at(0), at(1), at(2), at(3)];
    rgba.set([r, g, b, a], i * 4);
  }
  return { width, height, rgba };
}

/** The RGBA of a pixel of `readPng()`'s result. */
export const pixel = (png: ReturnType<typeof readPng>, x: number, y: number) => Array.from(png.rgba.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4));

/** A greyscale (opaque) PNG whose left half is `left` and right half `right`. */
export function halvesPng(width: number, height: number, left: number, right: number): Buffer {
  const row = Buffer.from([0, ...Array.from({ length: width }, (_, x) => (x < width / 2 ? [left, left, left, 255] : [right, right, right, 255])).flat()]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return withPixels(width, height, pixels);
}

function withPixels(width: number, height: number, pixels: Buffer): Buffer {
  const crc32 = (buffer: Buffer): number => {
    let crc = 0xffffffff;
    for (const byte of buffer) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const name = Buffer.from(type, 'ascii');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
    return Buffer.concat([length, name, data, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
