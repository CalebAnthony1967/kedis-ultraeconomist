"""
Dynamic SKILL.md Bundle Loader for KEDIS Data Explorer & AlphaEconomist Agents.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any, Dict

SKILLS_DIR = Path(__file__).resolve().parent


def load_skill_bundle(skill_name: str) -> Dict[str, Any]:
    """Loads SKILL.md metadata/instructions and companion Python helper path for a skill."""
    skill_dir = (SKILLS_DIR / skill_name).resolve()
    if not str(skill_dir).startswith(str(SKILLS_DIR.resolve())) or not skill_dir.is_dir():
        raise FileNotFoundError(f"Unknown KEDIS skill bundle: {skill_name}")

    md_path = skill_dir / "SKILL.md"
    if not md_path.exists():
        raise FileNotFoundError(f"Missing SKILL.md inside {skill_name}")

    content = md_path.read_text(encoding="utf-8")
    py_helpers = sorted(p for p in skill_dir.glob("*.py") if p.name != "__init__.py")
    helper_module = None
    if py_helpers:
        helper_path = py_helpers[0]
        spec = importlib.util.spec_from_file_location(f"kedis_skill_{skill_name}", helper_path)
        if spec and spec.loader:
            helper_module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(helper_module)

    return {
        "name": skill_name,
        "markdown": content,
        "helper_paths": [str(p) for p in py_helpers],
        "helper_module": helper_module,
    }
