import type { Handlers } from 'openapi-cli-kit';
import { CliError } from 'openapi-cli-kit';
import { batch, quotePython, type GimpRun } from './runtime.ts';
import { parsePair, prepareOutput, requireFile } from './shared.ts';

/** The image commands that are not operations of `ops.ts` (those run as batches of one). */
export function imageHandlers(run: GimpRun): Handlers {
  return {
    'image-info': async ({ args }) => {
      const file = args.image as string;
      requireFile(file);
      const body = await batch(run, `image = load_image(${quotePython(file)})
emit(image_info(image, ${quotePython(file)}))`);
      return { body };
    },
    'image-import': async ({ args, flags }) => {
      const file = args.image as string;
      const output = flags.out as string;
      requireFile(file);
      prepareOutput(output, [file], true);
      const body = await batch(run, `image = load_image(${quotePython(file)})
ensure_root(image)
emit(save_result(image, ${quotePython(output)}))`);
      return { body };
    },
    'image-assemble': async ({ flags }) => {
      const files = flags.layer as string[];
      const output = flags.out as string;
      files.forEach(requireFile);
      prepareOutput(output, files, true);
      const body = await batch(run, `files = ${JSON.stringify(files)}
image = load_image(files[0])
root = ensure_root(image)
base_layers = sequence(root.get_children())
if len(base_layers) == 1 and base_layers[0].get_name() == "Background":
    base_name = Gio.File.new_for_path(files[0]).get_basename()
    if base_name:
        base_layers[0].set_name(base_name.rsplit(".", 1)[0] if "." in base_name else base_name)
for filename in files[1:]:
    layer = Gimp.file_load_layer(Gimp.RunMode.NONINTERACTIVE, image, Gio.File.new_for_path(filename))
    if layer is None:
        raise CliFailure(400, "GIMP could not load layer " + filename)
    if not image.insert_layer(layer, root, 0):
        raise CliFailure(500, "GIMP could not insert layer " + filename)
emit(save_result(image, ${quotePython(output)}))`);
      return { body };
    },
    'image-flatten': async ({ args, flags }) => {
      const file = args.image as string;
      const output = flags.out as string;
      requireFile(file);
      prepareOutput(output, [file]);
      const body = await batch(run, `image = load_image(${quotePython(file)})
if image.flatten() is None:
    raise CliFailure(400, "GIMP could not flatten the image")
emit(save_result(image, ${quotePython(output)}))`);
      return { body };
    },
    'image-watermark': async ({ args, flags }) => {
      const file = args.image as string;
      const logo = flags.logo as string;
      const output = flags.out as string;
      const [x, y] = parsePair(flags.at as string, '--at');
      const opacity = flags.opacity as number;
      requireFile(file);
      requireFile(logo);
      prepareOutput(output, [file, logo], true);
      const body = await batch(run, `image = load_image(${quotePython(file)})
layer = Gimp.file_load_layer(Gimp.RunMode.NONINTERACTIVE, image, Gio.File.new_for_path(${quotePython(logo)}))
if layer is None:
    raise CliFailure(400, "GIMP could not load watermark " + ${quotePython(logo)})
root = ensure_root(image)
if not image.insert_layer(layer, root, 0):
    raise CliFailure(500, "GIMP could not insert watermark layer")
layer.set_offsets(${x}, ${y})
layer.set_opacity(${opacity})
layer.set_name("Watermark")
emit(save_result(image, ${quotePython(output)}))`);
      return { body };
    }
  };
}
