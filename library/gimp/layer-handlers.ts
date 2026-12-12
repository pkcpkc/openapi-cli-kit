import type { Handlers } from 'openapi-cli-kit';
import fs from 'node:fs';
import path from 'node:path';
import { batch, quotePython, type GimpRun } from './runtime.ts';
import { requireFile } from './shared.ts';

/** The layer commands that are not operations of `ops.ts` (those run as batches of one). */
export function layerHandlers(run: GimpRun): Handlers {
  return {
    'paths-export': async ({ args, flags }) => {
      const file = args.image as string;
      const directory = path.resolve(flags.dir as string);
      requireFile(file);
      fs.mkdirSync(directory, { recursive: true });
      const body = await batch(run, `import re
image = load_image(${quotePython(file)})
files = []
for index, item in enumerate(sequence(image.get_paths()), 1):
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", item.get_name()).strip("-.") or "path"
    output = ${quotePython(directory)} + "/" + str(index).zfill(2) + "-" + name + ".svg"
    if not image.export_path_to_file(Gio.File.new_for_path(output), item):
        raise CliFailure(500, "GIMP could not export path " + item.get_name())
    files.append(output)
emit({"directory": ${quotePython(directory)}, "files": files})`);
      return { body };
    }
  };
}
