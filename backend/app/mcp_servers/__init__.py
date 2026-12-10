"""
Loader & unified registry for KEDIS's 5 hardened MCP servers.
Supports hyphenated module filenames required by the specification:
  - mcp-postgres-sovereign.py
  - mcp-code-sandbox.py
  - mcp-gis-spatial.py
  - mcp-doc-factory.py
  - mcp-kippra-repo.py
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

MCP_DIR = Path(__file__).resolve().parent


def load_mcp_module(filename: str) -> Any:
    path = MCP_DIR / filename
    spec = importlib.util.spec_from_file_location(path.stem.replace("-", "_"), path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Unable to locate MCP module: {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
