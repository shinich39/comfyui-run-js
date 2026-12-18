"""
@author: shinich39
@title: comfyui-run-js
@nickname: comfyui-run-js
@version: 1.0.13
@description: Manipulate workflow via javascript on node.
"""

import json
from aiohttp import web
from server import PromptServer

from .nodes.node import *

_LOG_PREFIX = "comfyui-run-js"


@PromptServer.instance.routes.post("/shinich39/comfyui-run-js/log")
async def _log_to_python(request):
    try:
        payload = json.loads(await request.text())
    except (UnicodeDecodeError, ValueError):
        return web.Response(status=400)

    if not isinstance(payload, dict) or payload.get("level") not in {"log", "info", "debug", "warn", "error", "trace"}:
        return web.Response(status=400)

    message = str(payload.get("message", ""))[:131072]
    level = payload["level"].upper()
    prefix = f"[{_LOG_PREFIX}]"
    lines = message.splitlines() or [""]
    lines = [line[len(prefix):].lstrip() if line.startswith(prefix) else line for line in lines]
    print("\n".join(f"{prefix}[{level}] {line}" for line in lines), flush=True)
    return web.Response(status=204)

NODE_CLASS_MAPPINGS = {
  "RunJS": RunJS,
}

NODE_DISPLAY_NAME_MAPPINGS = {
  "RunJS": "Run JS",
}

WEB_DIRECTORY = "./js"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
