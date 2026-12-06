"""
=============================================================================
MCP Server: mcp-code-sandbox
=============================================================================
Hardened Air-Gapped Python & Econometric Execution Sandbox:
  - Pre-execution AST & import/dunder auditing blocking subprocess, ctypes,
    socket, pickle, eval/exec, os.environ, and dunder sandbox escapes.
  - Docker isolation args (`--network=none`, `--cap-drop=ALL`,
    `--security-opt=no-new-privileges`, `--read-only`, `--pids-limit=64`)
    when `SANDBOX_DOCKER_ENABLED=true`.
  - Safe timeout-enforced execution (`shell=False`) plus deterministic
    econometric OLS / descriptive statistics helpers.
=============================================================================
"""

from __future__ import annotations

import ast
import json
import logging
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

logger = logging.getLogger("MCP.CodeSandbox")


class CodeSandboxMCP:
    BLOCKED_MODULES = frozenset({
        "subprocess", "socket", "ctypes", "pickle", "marshal", "shelve",
        "sys", "os", "shutil", "pathlib", "importlib", "urllib", "requests",
        "httpx", "aiohttp", "http", "ftplib", "telnetlib", "builtins", "pty",
    })
    BLOCKED_BUILTINS = frozenset({
        "eval", "exec", "compile", "__import__", "open", "input", "breakpoint",
    })
    BLOCKED_DUNDER_ATTRS = frozenset({
        "__subclasses__", "__globals__", "__builtins__", "__code__",
        "__mro__", "__base__", "__bases__", "__class__", "__dict__",
    })

    def __init__(self, timeout_sec: int = 12, max_output_chars: int = 16000) -> None:
        self.timeout_sec = timeout_sec
        self.max_output_chars = max_output_chars
        self.docker_enabled = os.getenv("SANDBOX_DOCKER_ENABLED", "false").lower() == "true"
        self.docker_image = os.getenv("SANDBOX_DOCKER_IMAGE", "python:3.11-slim")

    def audit_script(self, python_code: str) -> Dict[str, Any]:
        """Parses Python script via AST to block unsafe modules, builtins, and dunder escapes."""
        if not python_code or not python_code.strip():
            return {"safe": False, "reason": "Empty Python script."}
        if len(python_code) > 40000:
            return {"safe": False, "reason": "Script exceeds maximum 40KB size."}

        try:
            tree = ast.parse(python_code)
        except SyntaxError as exc:
            return {"safe": False, "reason": f"Python syntax error: {exc}"}

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    base_mod = alias.name.split(".")[0]
                    if base_mod in self.BLOCKED_MODULES:
                        return {"safe": False, "reason": f"Restricted import '{base_mod}' blocked."}
            elif isinstance(node, ast.ImportFrom):
                if node.module and node.module.split(".")[0] in self.BLOCKED_MODULES:
                    return {"safe": False, "reason": f"Restricted import from '{node.module}' blocked."}
            elif isinstance(node, ast.Attribute):
                if node.attr in self.BLOCKED_DUNDER_ATTRS:
                    return {"safe": False, "reason": f"Restricted dunder attribute '{node.attr}' blocked."}
            elif isinstance(node, ast.Call):
                if isinstance(node.func, ast.Name) and node.func.id in self.BLOCKED_BUILTINS:
                    return {"safe": False, "reason": f"Restricted builtin '{node.func.id}' blocked."}
                if isinstance(node.func, ast.Attribute) and node.func.attr in ("system", "popen", "spawn"):
                    return {"safe": False, "reason": f"Restricted call '.{node.func.attr}()' blocked."}

        return {"safe": True, "reason": "AST audit passed."}

    @staticmethod
    def run_ols_regression(y: List[float], x: List[float]) -> Dict[str, Any]:
        """Deterministic bivariate OLS estimation (used by econometric tool/fallback paths)."""
        if len(y) != len(x) or len(y) < 3:
            raise ValueError("OLS requires matching x and y series with at least 3 observations.")
        n = len(y)
        mean_x = sum(x) / n
        mean_y = sum(y) / n
        sxx = sum((xi - mean_x) ** 2 for xi in x)
        syy = sum((yi - mean_y) ** 2 for yi in y)
        sxy = sum((xi - mean_x) * (yi - mean_y) for xi, yi in zip(x, y))
        if sxx == 0:
            raise ValueError("Zero variance in explanatory variable x.")

        slope = sxy / sxx
        intercept = mean_y - slope * mean_x
        residuals = [yi - (intercept + slope * xi) for xi, yi in zip(x, y)]
        rss = sum(r ** 2 for r in residuals)
        r_squared = 1.0 - (rss / syy) if syy > 0 else 0.0
        dof = max(n - 2, 1)
        sigma2 = rss / dof
        se_slope = math.sqrt(sigma2 / sxx) if sxx > 0 else 0.0
        t_stat = slope / se_slope if se_slope > 0 else 0.0
        # Normal tail approximation for two-sided p-value when scipy isn't loaded
        p_approx = math.erfc(abs(t_stat) / math.sqrt(2.0))

        diagnostic_flags = {
            "low_sample_size": n < 30,
            "low_r_squared": r_squared < 0.15,
            "requires_gate_3_signoff": (n < 30 or r_squared < 0.15),
        }
        return {
            "n_obs": n,
            "intercept": round(intercept, 6),
            "slope": round(slope, 6),
            "r_squared": round(r_squared, 6),
            "std_err_slope": round(se_slope, 6),
            "t_statistic": round(t_stat, 4),
            "p_value": round(p_approx, 6),
            "diagnostic_flags": diagnostic_flags,
        }

    async def execute_script(
        self,
        python_code: str,
        artifact_context: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Executes audited Python code inside an air-gapped container or restricted subprocess."""
        audit = self.audit_script(python_code)
        if not audit["safe"]:
            raise PermissionError(f"CodeSandbox AST block: {audit['reason']}")

        context_payload = json.dumps(artifact_context or {})

        with tempfile.TemporaryDirectory(prefix="kedis_sandbox_") as tmpdir:
            tmp_root = Path(tmpdir).resolve()
            script_path = (tmp_root / "run_analysis.py").resolve()
            context_path = (tmp_root / "context.json").resolve()
            if not str(script_path).startswith(str(tmp_root) + os.sep):
                raise PermissionError("Path traversal blocked.")

            context_path.write_text(context_payload, encoding="utf-8")
            wrapper_code = (
                "import json, math, statistics\n"
                "with open('context.json', 'r', encoding='utf-8') as _f:\n"
                "    CONTEXT = json.load(_f)\n"
                f"{python_code}\n"
            )
            script_path.write_text(wrapper_code, encoding="utf-8")

            if self.docker_enabled:
                cmd = [
                    "docker", "run", "--rm",
                    "--network=none",
                    "--cap-drop=ALL",
                    "--security-opt=no-new-privileges",
                    "--read-only",
                    "--memory=512m",
                    "--cpus=1",
                    "--pids-limit=64",
                    "-v", f"{tmp_root}:/workspace:ro",
                    "-w", "/workspace",
                    self.docker_image,
                    "python3", "/workspace/run_analysis.py",
                ]
            else:
                # Isolated subprocess with minimal stripped environment (-I)
                cmd = [sys.executable, "-I", str(script_path)]

            try:
                proc = subprocess.run(
                    cmd,
                    cwd=str(tmp_root),
                    env={"PATH": "/usr/bin:/bin", "PYTHONDONTWRITEBYTECODE": "1"},
                    capture_output=True,
                    text=True,
                    timeout=self.timeout_sec,
                    shell=False,
                )
            except subprocess.TimeoutExpired as exc:
                raise TimeoutError(f"Sandbox script timed out after {self.timeout_sec}s.") from exc

            stdout = (proc.stdout or "")[: self.max_output_chars]
            stderr = (proc.stderr or "")[: 4000]
            if proc.returncode != 0:
                return {
                    "status": "error",
                    "exit_code": proc.returncode,
                    "stdout": stdout,
                    "stderr": stderr,
                }

            return {
                "status": "success",
                "exit_code": 0,
                "stdout": stdout.strip(),
                "stderr": stderr.strip(),
                "isolation_mode": "docker_airgapped" if self.docker_enabled else "subprocess_isolated",
            }
