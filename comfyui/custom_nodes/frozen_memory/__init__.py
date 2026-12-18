"""
Frozen's memory route for ComfyUI, on this PC: which models ComfyUI holds and how much of each sits in VRAM,
and its process id, so the worker can read the process's VRAM from Windows' counter. ComfyUI has no route
for either. The launcher loads it through `comfyui/extra_model_paths.yaml`; it adds no nodes.
"""

import os

from aiohttp import web

import comfy.model_management as model_management
from server import PromptServer

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}


def model_name(patcher):
    """
    The file a model was loaded from, as its loader recorded it to load it again. A model without one (the
    KV cache, an upscale model) goes by its class.
    """
    init = getattr(patcher, "cached_patcher_init", None)
    if init and len(init) > 1 and init[1]:
        first = init[1][0]
        paths = first if isinstance(first, (list, tuple)) else [first]
        names = [os.path.basename(path) for path in paths if isinstance(path, str)]
        if names:
            return " + ".join(names)
    return type(patcher.model).__name__


@PromptServer.instance.routes.get("/frozen/memory")
async def frozen_memory(request):
    models = []
    for loaded in list(model_management.current_loaded_models):
        patcher = loaded.model
        if patcher is None:
            continue
        try:
            models.append(
                {
                    "name": model_name(patcher),
                    "vram": int(patcher.loaded_size()),
                    "size": int(patcher.model_size()),
                }
            )
        except Exception:
            # A model being loaded or let go as this runs; the next read has it
            continue

    return web.json_response({"pid": os.getpid(), "models": models})
