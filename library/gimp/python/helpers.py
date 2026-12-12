def sequence(raw):
    if isinstance(raw, tuple):
        raw = next((value for value in raw if not isinstance(value, int)), [])
    return list(raw or [])

def load_image(filename):
    try:
        image = Gimp.file_load(Gimp.RunMode.NONINTERACTIVE, Gio.File.new_for_path(filename))
    except Exception as error:
        raise CliFailure(400, "Could not load " + filename + ": " + str(error))
    if image is None:
        raise CliFailure(400, "GIMP could not load " + filename)
    return image

def save_image(image, filename):
    try:
        saved = Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, image, Gio.File.new_for_path(filename), None)
    except Exception as error:
        raise CliFailure(500, "GIMP could not save " + filename + ": " + str(error))
    if not saved:
        raise CliFailure(500, "GIMP could not save " + filename)

def all_layers(layers):
    result = []
    for layer in sequence(layers):
        result.append(layer)
        if isinstance(layer, Gimp.GroupLayer):
            result.extend(all_layers(layer.get_children()))
    return result

def encode_component(value):
    return value.replace("~", "~0").replace("/", "~1")

def decode_component(value):
    return value.replace("~1", "/").replace("~0", "~")

def item_path(parent, item):
    component = encode_component(item.get_name())
    return component if not parent else parent + "/" + component

def find_item(image, item_path_value):
    parts = [decode_component(part) for part in item_path_value.split("/") if part]
    if not parts:
        raise CliFailure(400, "Layer path cannot be empty")
    siblings = sequence(image.get_layers())
    item = None
    for index, part in enumerate(parts):
        matches = [candidate for candidate in siblings if candidate.get_name() == part]
        if not matches:
            raise CliFailure(404, "No layer/group at path " + item_path_value)
        if len(matches) > 1:
            raise CliFailure(400, "Layer path is ambiguous: " + item_path_value)
        item = matches[0]
        if index < len(parts) - 1:
            if not isinstance(item, Gimp.GroupLayer):
                raise CliFailure(400, "Path component is not a group: " + part)
            siblings = sequence(item.get_children())
    return item

def find_group(image, item_path_value):
    group = find_item(image, item_path_value)
    if not isinstance(group, Gimp.GroupLayer):
        raise CliFailure(400, "Destination is not a group: " + item_path_value)
    return group

def parent_and_siblings(image, item):
    parent = item.get_parent()
    siblings = sequence(parent.get_children()) if parent is not None else sequence(image.get_layers())
    return parent, siblings

def ensure_root(image):
    name = "Root"
    top = sequence(image.get_layers())
    roots = [item for item in top if isinstance(item, Gimp.GroupLayer) and item.get_name() == name]
    if len(roots) > 1:
        raise CliFailure(400, "More than one top-level group is named " + name)
    root = roots[0] if roots else None
    if root is None:
        if any(item.get_name() == name for item in top):
            raise CliFailure(400, "A non-group layer is already named " + name)
        root = Gimp.GroupLayer.new(image, name)
        if root is None or not image.insert_layer(root, None, 0):
            raise CliFailure(500, "GIMP could not create the root group " + name)
        for index, item in enumerate(top):
            if not image.reorder_item(item, root, index):
                raise CliFailure(500, "GIMP could not move an existing layer into the root group")
    else:
        position = len(sequence(root.get_children()))
        for item in top:
            if item != root:
                if not image.reorder_item(item, root, position):
                    raise CliFailure(500, "GIMP could not move an existing layer into the root group")
                position += 1
    return root

def offsets(layer):
    raw = layer.get_offsets()
    if isinstance(raw, tuple) and len(raw) >= 3 and isinstance(raw[0], bool):
        return raw[1], raw[2]
    return raw[0], raw[1]

def filter_names(layer):
    try:
        return [item.get_name() for item in sequence(layer.get_filters())]
    except Exception:
        return []

def layer_info(layer, parent_path=""):
    x, y = offsets(layer)
    group = isinstance(layer, Gimp.GroupLayer)
    path = item_path(parent_path, layer)
    value = {
        "name": layer.get_name(),
        "path": path,
        "visible": layer.get_visible(),
        "opacity": layer.get_opacity(),
        "width": layer.get_width(),
        "height": layer.get_height(),
        "x": x,
        "y": y,
        "group": group,
        "id": layer.get_id(),
        "filters": filter_names(layer),
    }
    mask = layer.get_mask()
    if mask is not None:
        value["mask"] = {
            "name": mask.get_name(),
            "visible": mask.get_visible(),
            "opacity": mask.get_opacity(),
            "showMask": layer.get_show_mask(),
            "applyMask": layer.get_apply_mask(),
            "editMask": layer.get_edit_mask(),
        }
    if group:
        value["children"] = [layer_info(child, path) for child in sequence(layer.get_children())]
    return value

def image_info(image, filename):
    return {
        "file": filename,
        "width": image.get_width(),
        "height": image.get_height(),
        "baseType": str(image.get_base_type()),
        "layers": [layer_info(layer) for layer in sequence(image.get_layers())],
    }

def save_result(image, filename):
    save_image(image, filename)
    return {
        "file": filename,
        "width": image.get_width(),
        "height": image.get_height(),
        "format": filename.rsplit(".", 1)[-1].upper() if "." in filename else "",
        "layers": len(all_layers(image.get_layers())),
    }

def isolate_item(image, item):
    current = item
    while current is not None:
        parent = current.get_parent()
        siblings = sequence(parent.get_children()) if parent is not None else sequence(image.get_layers())
        for sibling in siblings:
            if sibling != current and not image.remove_layer(sibling):
                raise CliFailure(500, "GIMP could not isolate the selected layer/group")
        current = parent

def visible_item(image, item):
    current = item
    while current is not None:
        current.set_visible(True)
        current = current.get_parent()

def export_mask(image, item_path_value, filename):
    copy = image.duplicate()
    item = find_item(copy, item_path_value)
    if item.get_mask() is None:
        return False
    visible_item(copy, item)
    isolate_item(copy, item)
    if not item.set_show_mask(True):
        raise CliFailure(500, "GIMP could not display the layer mask for export")
    save_image(copy, filename)
    return True


# Operations: each changes or reads the open image. A single command runs one of them; `batch` runs a list of them on one
# load and one save (`run_operations`). Arguments come checked and converted by `ops.ts` (paths absolute, pairs as lists).

def item_path_of(item):
    names = []
    current = item
    while current is not None:
        names.append(encode_component(current.get_name()))
        current = current.get_parent()
    return "/".join(reversed(names))

def item_result(item):
    return {"path": item_path_of(item)}

def insert_at(image, item, parent, index):
    if not image.insert_layer(item, parent, index):
        raise CliFailure(500, "GIMP could not insert " + item.get_name())

def load_layer(image, filename):
    try:
        layer = Gimp.file_load_layer(Gimp.RunMode.NONINTERACTIVE, image, Gio.File.new_for_path(filename))
    except Exception as error:
        raise CliFailure(400, "GIMP could not load " + filename + ": " + str(error))
    if layer is None:
        raise CliFailure(400, "GIMP could not load " + filename)
    return layer

def require_layer(item, action):
    if isinstance(item, Gimp.GroupLayer):
        raise CliFailure(400, "Cannot " + action + " a group (" + item_path_of(item) + "): address one of its layers")

def require_mask(item):
    mask = item.get_mask()
    if mask is None:
        raise CliFailure(400, item_path_of(item) + " has no mask: add one with mask-add or mask-set --from")
    return mask

def bounds(item):
    x, y = offsets(item)
    return {"x": x, "y": y, "width": item.get_width(), "height": item.get_height()}

def paste_into(source, target):
    """Pastes a drawable's pixels into another drawable at the target's own offsets; returns the floating selection."""
    Gimp.Selection.none(source.get_image())
    if not Gimp.edit_copy([source]):
        raise CliFailure(500, "GIMP could not copy " + source.get_name())
    floating = sequence(Gimp.edit_paste(target, False))
    if not floating:
        raise CliFailure(500, "GIMP could not paste into " + target.get_name())
    x, y = offsets(target)
    floating[0].set_offsets(x, y)
    return floating[0]

def op_layers_list(image, a):
    return image_info(image, SOURCE)

def op_layers_add(image, a):
    ensure_root(image)
    parent = find_group(image, a["group"])
    paths = []
    for filename in a["layer"]:
        layer = load_layer(image, filename)
        insert_at(image, layer, parent, 0)
        paths.append(item_path_of(layer))
    return {"paths": paths}

def op_layers_set(image, a):
    item = find_item(image, a["layer"])
    if a.get("name") is not None:
        item.set_name(a["name"])
    if a.get("visible") is not None:
        item.set_visible(bool(a["visible"]))
    if a.get("opacity") is not None:
        item.set_opacity(float(a["opacity"]))
    if a.get("offset") is not None:
        item.set_offsets(a["offset"][0], a["offset"][1])
    if a.get("composite") is not None:
        item.set_composite_space(getattr(Gimp.LayerColorSpace, {"auto": "AUTO", "linear": "RGB_LINEAR", "perceptual": "RGB_PERCEPTUAL"}[a["composite"]]))
    return item_result(item)

def op_layers_show(image, a):
    item = find_item(image, a["layer"])
    item.set_visible(True)
    return item_result(item)

def op_layers_hide(image, a):
    item = find_item(image, a["layer"])
    item.set_visible(False)
    return item_result(item)

def op_layers_mask_add(image, a):
    layer = find_item(image, a["layer"])
    mask = layer.create_mask(getattr(Gimp.AddMaskType, a["type"]))
    if mask is None or not layer.add_mask(mask):
        raise CliFailure(400, "GIMP could not add a " + a["type"].lower() + " mask to " + a["layer"])
    return item_result(layer)

def op_layers_group_add(image, a):
    ensure_root(image)
    parent = find_group(image, a["parent"])
    if any(item.get_name() == a["name"] for item in sequence(parent.get_children())):
        raise CliFailure(400, "A layer/group named " + a["name"] + " already exists in " + a["parent"])
    group = Gimp.GroupLayer.new(image, a["name"])
    if group is None:
        raise CliFailure(500, "GIMP could not create group " + a["name"])
    insert_at(image, group, parent, a["index"])
    return item_result(group)

def op_layers_move(image, a):
    item = find_item(image, a["layer"])
    parent = find_group(image, a["to"])
    if not image.reorder_item(item, parent, a["index"]):
        raise CliFailure(400, "GIMP could not move " + a["layer"] + " into " + a["to"])
    return item_result(item)

def op_layers_group(image, a):
    name = a["name"]
    items = [find_item(image, item_path_value) for item_path_value in a["layer"]]
    if len(set(item.get_id() for item in items)) != len(items):
        raise CliFailure(400, "A layer/group was selected more than once")
    parent, siblings = parent_and_siblings(image, items[0])
    if any(item.get_parent() != parent for item in items):
        raise CliFailure(400, "All selected layers/groups must have the same parent; use layers move first")
    if any(item.get_name() == name for item in siblings):
        raise CliFailure(400, "A layer/group named " + name + " already exists in this group")
    ordered = [item for item in siblings if item in items]
    position = min(siblings.index(item) for item in ordered)
    group = Gimp.GroupLayer.new(image, name)
    if group is None:
        raise CliFailure(500, "GIMP could not create group " + name)
    insert_at(image, group, parent, position)
    for index, item in enumerate(ordered):
        if not image.reorder_item(item, group, index):
            raise CliFailure(500, "GIMP could not move " + item.get_name() + " into the new group")
    return item_result(group)

def op_layers_merge(image, a):
    items = [find_item(image, item_path_value) for item_path_value in a["layer"]]
    if len(set(item.get_id() for item in items)) != len(items):
        raise CliFailure(400, "A layer/group was selected more than once")
    if len(items) == 1 and not isinstance(items[0], Gimp.GroupLayer):
        raise CliFailure(400, "Select at least two sibling layers, or one group to merge")
    if len(items) == 1:
        merged = items[0].merge()
    else:
        parent, siblings = parent_and_siblings(image, items[0])
        if any(item.get_parent() != parent for item in items):
            raise CliFailure(400, "Selected layers/groups must have the same parent")
        ordered = [item for item in siblings if item in items]
        if len(ordered) != len(items):
            raise CliFailure(400, "Could not resolve all selected layer/group paths")
        position = min(siblings.index(item) for item in ordered)
        group = Gimp.GroupLayer.new(image, a["name"])
        if group is None:
            raise CliFailure(500, "GIMP could not create a temporary merge group")
        insert_at(image, group, parent, position)
        for index, item in enumerate(ordered):
            visible_item(image, item)
            if not image.reorder_item(item, group, index):
                raise CliFailure(500, "GIMP could not move " + item.get_name() + " into the merge group")
        merged = group.merge()
    if merged is None:
        raise CliFailure(400, "GIMP could not merge the selected layer/group contents")
    merged.set_name(a["name"])
    return item_result(merged)

def op_layers_delete(image, a):
    item = find_item(image, a["layer"])
    if not image.remove_layer(item):
        raise CliFailure(400, "GIMP could not delete " + a["layer"])
    return {}

def op_layers_duplicate(image, a):
    item = find_item(image, a["layer"])
    copy = item.copy()
    if copy is None:
        raise CliFailure(500, "GIMP could not copy " + a["layer"])
    if a.get("to") is not None:
        parent = find_group(image, a["to"])
        index = a.get("index") if a.get("index") is not None else 0
    else:
        parent, siblings = parent_and_siblings(image, item)
        index = a.get("index") if a.get("index") is not None else siblings.index(item)
    insert_at(image, copy, parent, index)
    if a.get("name"):
        copy.set_name(a["name"])
    if a.get("hidden"):
        copy.set_visible(False)
    return item_result(copy)

def op_layers_replace(image, a):
    item = find_item(image, a["layer"])
    require_layer(item, "replace the pixels of")
    parent, siblings = parent_and_siblings(image, item)
    index = siblings.index(item)
    x, y = a["at"] if a.get("at") is not None else offsets(item)
    name, visible, opacity, mode = item.get_name(), item.get_visible(), item.get_opacity(), item.get_mode()
    composite, blend = item.get_composite_space(), item.get_blend_space()
    layer = load_layer(image, a["from"])
    insert_at(image, layer, parent, index)
    layer.set_offsets(x, y)
    if not layer.has_alpha():
        layer.add_alpha()
    mask = item.get_mask()
    if mask is not None:
        # The mask stays where it is on the canvas: the new layer's mask is the old one, as a selection
        image.select_item(Gimp.ChannelOps.REPLACE, mask)
        new_mask = layer.create_mask(Gimp.AddMaskType.SELECTION)
        Gimp.Selection.none(image)
        if new_mask is None or not layer.add_mask(new_mask):
            raise CliFailure(500, "GIMP could not carry the mask of " + a["layer"] + " over")
        layer.set_apply_mask(item.get_apply_mask())
    if not image.remove_layer(item):
        raise CliFailure(500, "GIMP could not remove the old pixels of " + a["layer"])
    layer.set_name(name)
    layer.set_visible(visible)
    layer.set_opacity(opacity)
    layer.set_mode(mode)
    layer.set_composite_space(composite)
    layer.set_blend_space(blend)
    return {**item_result(layer), **bounds(layer)}

def op_layers_scale(image, a):
    item = find_item(image, a["layer"])
    x, y = offsets(item)
    if not item.scale(a["size"][0], a["size"][1], False):
        raise CliFailure(400, "GIMP could not scale " + a["layer"])
    item.set_offsets(x, y)
    return {**item_result(item), **bounds(item)}

def op_layers_crop(image, a):
    item = find_item(image, a["layer"])
    require_layer(item, "crop")
    x, y, width, height = a["rect"]
    if x + width > item.get_width() or y + height > item.get_height():
        raise CliFailure(400, "The crop " + ",".join(str(v) for v in a["rect"]) + " reaches past " + a["layer"] + " (" + str(item.get_width()) + "x" + str(item.get_height()) + ")")
    if not item.resize(width, height, -x, -y):
        raise CliFailure(400, "GIMP could not crop " + a["layer"])
    return {**item_result(item), **bounds(item)}

def op_layers_resize(image, a):
    item = find_item(image, a["layer"])
    require_layer(item, "resize")
    x, y = a["at"]
    if not item.resize(a["size"][0], a["size"][1], x, y):
        raise CliFailure(400, "GIMP could not resize " + a["layer"])
    return {**item_result(item), **bounds(item)}

def op_layers_mask_set(image, a):
    item = find_item(image, a["layer"])
    if a.get("from") is not None:
        mask = item.get_mask()
        if mask is None:
            mask = item.create_mask(Gimp.AddMaskType.WHITE)
            if mask is None or not item.add_mask(mask):
                raise CliFailure(400, "GIMP could not add a mask to " + a["layer"])
            mask = item.get_mask()
        source = load_layer(image, a["from"])
        if source.get_width() != item.get_width() or source.get_height() != item.get_height():
            source.delete()
            raise CliFailure(400, "The mask image " + a["from"] + " must be the size of " + a["layer"] + " (" + str(item.get_width()) + "x" + str(item.get_height()) + ")")
        insert_at(image, source, None, 0)
        floating = paste_into(source, mask)
        if a.get("multiply"):
            floating.set_mode(Gimp.LayerMode.MULTIPLY)
        Gimp.floating_sel_anchor(floating)
        image.remove_layer(source)
    if a.get("invert"):
        require_mask(item).invert(False)
    if a.get("enabled") is not None:
        require_mask(item)
        item.set_apply_mask(bool(a["enabled"]))
    return item_result(item)

def op_layers_mask_remove(image, a):
    item = find_item(image, a["layer"])
    require_mask(item)
    if not a.get("apply"):
        item.remove_mask(Gimp.MaskApplyMode.DISCARD)
        return item_result(item)
    if isinstance(item, Gimp.GroupLayer):
        # A group's mask can only be burnt into its merged pixels
        name = item.get_name()
        merged = item.merge()
        if merged is None:
            raise CliFailure(400, "GIMP could not merge " + a["layer"] + " to apply its mask")
        if merged.get_mask() is not None:
            merged.remove_mask(Gimp.MaskApplyMode.APPLY)
        merged.set_name(name)
        return item_result(merged)
    item.remove_mask(Gimp.MaskApplyMode.APPLY)
    return item_result(item)

def op_layers_render(image, a):
    copy = image.duplicate()
    try:
        item = find_item(copy, a["layer"])
        visible_item(copy, item)
        isolate_item(copy, item)
        if a.get("canvas"):
            box = {"x": 0, "y": 0, "width": copy.get_width(), "height": copy.get_height()}
        else:
            box = bounds(item)
            if box["width"] <= 0 or box["height"] <= 0:
                raise CliFailure(400, a["layer"] + " is empty: nothing to render")
            # The canvas becomes the item's bounds, which may reach past the image's
            if not copy.resize(box["width"], box["height"], -box["x"], -box["y"]):
                raise CliFailure(500, "GIMP could not fit the canvas to " + a["layer"])
        save_image(copy, a["out"])
    finally:
        copy.delete()
    return box

def op_layers_mask_render(image, a):
    item = find_item(image, a["layer"])
    mask = require_mask(item)
    width, height = mask.get_width(), mask.get_height()
    picture = Gimp.Image.new(width, height, Gimp.ImageBaseType.GRAY)
    try:
        layer = Gimp.Layer.new(picture, "mask", width, height, Gimp.ImageType.GRAY_IMAGE, 100, Gimp.LayerMode.NORMAL)
        insert_at(picture, layer, None, 0)
        floating = paste_into(mask, layer)
        Gimp.floating_sel_anchor(floating)
        save_image(picture, a["out"])
    finally:
        picture.delete()
    return bounds(item)

def op_layers_copy(image, a):
    item = find_item(image, a["layer"])
    other = load_image(a["into"])
    try:
        parent = find_group(other, a["group"]) if a.get("group") else None
        copy = Gimp.Layer.new_from_drawable(item, other)
        if copy is None:
            raise CliFailure(500, "GIMP could not copy " + a["layer"] + " into " + a["into"])
        insert_at(other, copy, parent, a.get("index") or 0)
        if a.get("name"):
            copy.set_name(a["name"])
        result = item_result(copy)
        save_image(other, a["save"])
    finally:
        other.delete()
    return result

def op_image_export(image, a):
    copy = image.duplicate()
    try:
        save_image(copy, a["out"])
    finally:
        copy.delete()
    return {"width": image.get_width(), "height": image.get_height(), "format": a["format"], "layers": len(all_layers(image.get_layers()))}

def op_image_effect(image, a):
    preset, amount = a["preset"], a.get("amount")
    if a.get("layer") is None:
        roots = [layer for layer in sequence(image.get_layers()) if isinstance(layer, Gimp.GroupLayer) and layer.get_name() == "Root"]
        candidates = sequence(roots[0].get_children()) if roots else sequence(image.get_layers())
        candidates = [layer for layer in candidates if layer.get_visible()]
        if not candidates:
            raise CliFailure(400, "The root group has no visible layer or group")
        layer = candidates[0]
    else:
        layer = find_item(image, a["layer"])
    operation, filter_name = {
        "blur": ("gegl:gaussian-blur", "Gaussian Blur"),
        "sharpen": ("gegl:unsharp-mask", "Unsharp Mask"),
        "grayscale": ("gimp:desaturate", "Grayscale"),
    }[preset]
    if operation not in sequence(Gimp.DrawableFilter.operation_get_available()):
        raise CliFailure(400, "This GIMP installation does not provide the GEGL operation " + operation)
    drawable_filter = Gimp.DrawableFilter.new(layer, operation, filter_name)
    if drawable_filter is None:
        raise CliFailure(400, "GIMP could not create the " + filter_name + " filter")
    config = drawable_filter.get_config()
    if preset == "blur":
        config.set_property("std-dev-x", float(amount))
        config.set_property("std-dev-y", float(amount))
    elif preset == "sharpen":
        config.set_property("std-dev", float(amount))
        config.set_property("scale", 1.0)
        config.set_property("threshold", 0.0)
    drawable_filter.update()
    layer.append_filter(drawable_filter)
    return item_result(layer)

def op_image_text_add(image, a):
    import gi
    gi.require_version("Gegl", "0.4")
    from gi.repository import Gegl
    root = ensure_root(image)
    if a["font"] == "auto":
        fonts = sequence(Gimp.fonts_get_list(None))
        font = fonts[0] if fonts else None
    else:
        font = Gimp.Font.get_by_name(a["font"])
    if font is None:
        raise CliFailure(400, "GIMP has no loaded font named " + a["font"])
    layer = Gimp.TextLayer.new(image, a["text"], font, a["size"], Gimp.Unit.pixel())
    if layer is None:
        raise CliFailure(400, "GIMP could not create the text layer")
    layer.set_color(Gegl.Color.new(a["color"]))
    insert_at(image, layer, root, 0)
    layer.set_offsets(a["at"][0], a["at"][1])
    return item_result(layer)

def op_image_resize(image, a):
    if not image.scale(a["size"][0], a["size"][1]):
        raise CliFailure(400, "GIMP could not scale the image")
    return {}

def op_image_crop(image, a):
    x, y, width, height = a["rect"]
    if not image.crop(width, height, x, y):
        raise CliFailure(400, "Crop rectangle is outside the image bounds")
    return {}

def op_image_canvas(image, a):
    x, y = a["at"]
    if not image.resize(a["size"][0], a["size"][1], x, y):
        raise CliFailure(400, "GIMP could not resize the canvas")
    return {}

def op_image_transform(image, a):
    if a.get("rotate") is not None and not image.rotate(getattr(Gimp.RotationType, "DEGREES" + str(a["rotate"]))):
        raise CliFailure(400, "GIMP could not rotate the image")
    if a.get("flip") is not None and not image.flip(getattr(Gimp.OrientationType, a["flip"].upper())):
        raise CliFailure(400, "GIMP could not flip the image")
    return {}

OPERATIONS = {
    "layers-list": op_layers_list,
    "layers-add": op_layers_add,
    "layers-set": op_layers_set,
    "layers-show": op_layers_show,
    "layers-hide": op_layers_hide,
    "layers-mask-add": op_layers_mask_add,
    "layers-group-add": op_layers_group_add,
    "layers-move": op_layers_move,
    "layers-group": op_layers_group,
    "layers-merge": op_layers_merge,
    "layers-delete": op_layers_delete,
    "layers-duplicate": op_layers_duplicate,
    "layers-replace": op_layers_replace,
    "layers-scale": op_layers_scale,
    "layers-crop": op_layers_crop,
    "layers-resize": op_layers_resize,
    "layers-mask-set": op_layers_mask_set,
    "layers-mask-remove": op_layers_mask_remove,
    "layers-render": op_layers_render,
    "layers-mask-render": op_layers_mask_render,
    "layers-copy": op_layers_copy,
    "image-export": op_image_export,
    "image-effect": op_image_effect,
    "image-text-add": op_image_text_add,
    "image-resize": op_image_resize,
    "image-crop": op_image_crop,
    "image-transform": op_image_transform,
    "image-canvas": op_image_canvas,
}

def run_operations(image, entries):
    """Runs the operations in order on the open image; a failure names its index (`op`)."""
    results = []
    for index, entry in enumerate(entries):
        operation = OPERATIONS.get(entry.get("op"))
        try:
            if operation is None:
                raise CliFailure(400, "Unknown operation " + str(entry.get("op")))
            results.append(operation(image, entry) or {})
        except CliFailure as error:
            error.op = index
            raise
        except Exception as error:
            failure = CliFailure(500, str(entry.get("op")) + ": " + str(error))
            failure.op = index
            raise failure
    return results
