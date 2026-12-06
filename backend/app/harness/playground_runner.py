"""
=============================================================================
KEDIS Module 7: Prompt & Agent Playground Runner (Python Harness)
=============================================================================
Provides:
  - Automatic template variable parser ({{var}} & {var})
  - Six-role message serializer (System, Human, Chat, Tool, Function, Message list)
  - Live MCP server JSON Schema loader & staging tool executor
  - SKILL.md & Git-backed Prompt Registry loader
  - Structured Output Schema validator
  - Dual-Mode LLMProviderFactory routing (Cloud active, Local vLLM standby)
=============================================================================
"""

import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.app.harness.llm_provider import llm_factory


SKILLS_DIR = Path(__file__).resolve().parents[1] / "skills"

SIX_ROLES = ("System", "Human", "Chat", "Tool", "Function", "Message list")

MCP_TOOL_SCHEMAS: List[Dict[str, Any]] = [
    {
        "id": "mcp-postgres-sovereign:execute_query",
        "server": "mcp-postgres-sovereign",
        "name": "execute_query",
        "description": "Read-only parameterized SQL query with EXPLAIN cost checks and keyword allow-listing.",
        "parameters": {
            "type": "object",
            "properties": {
                "sql_query": {"type": "string"},
                "parameters": {"type": "array", "items": {"type": "string"}},
                "admin_tier": {"type": "string", "enum": ["National", "County", "Sub-County", "Ward"]},
            },
            "required": ["sql_query"],
        },
    },
    {
        "id": "mcp-postgres-sovereign:vector_search",
        "server": "mcp-postgres-sovereign",
        "name": "vector_search",
        "description": "pgvector cosine similarity search over KEDIS indicator methodologies.",
        "parameters": {
            "type": "object",
            "properties": {
                "query_text": {"type": "string"},
                "match_threshold": {"type": "number"},
                "match_count": {"type": "integer"},
            },
            "required": ["query_text"],
        },
    },
    {
        "id": "mcp-code-sandbox:execute_script",
        "server": "mcp-code-sandbox",
        "name": "execute_script",
        "description": "AST-audited air-gapped Python script execution.",
        "parameters": {
            "type": "object",
            "properties": {
                "python_code": {"type": "string"},
                "artifact_id": {"type": "string"},
            },
            "required": ["python_code"],
        },
    },
    {
        "id": "mcp-gis-spatial:generate_choropleth",
        "server": "mcp-gis-spatial",
        "name": "generate_choropleth",
        "description": "PostGIS GeoJSON choropleth spec generator.",
        "parameters": {
            "type": "object",
            "properties": {
                "indicator_code": {"type": "string"},
                "admin_tier": {"type": "string", "enum": ["County", "Sub-County", "Ward"]},
                "year": {"type": "integer"},
            },
            "required": ["indicator_code", "admin_tier", "year"],
        },
    },
    {
        "id": "mcp-gis-spatial:compute_morans_i",
        "server": "mcp-gis-spatial",
        "name": "compute_morans_i",
        "description": "PySAL Moran's I spatial clustering statistic.",
        "parameters": {
            "type": "object",
            "properties": {
                "indicator_code": {"type": "string"},
                "admin_tier": {"type": "string", "enum": ["County", "Ward"]},
            },
            "required": ["indicator_code"],
        },
    },
    {
        "id": "mcp-doc-factory:render_pdf_brief",
        "server": "mcp-doc-factory",
        "name": "render_pdf_brief",
        "description": "WeasyPrint PDF policy brief renderer with SPI provenance table.",
        "parameters": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "executive_summary": {"type": "string"},
                "provenance_records": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["title", "executive_summary"],
        },
    },
    {
        "id": "mcp-doc-factory:render_docx_brief",
        "server": "mcp-doc-factory",
        "name": "render_docx_brief",
        "description": "python-docx Word policy brief renderer.",
        "parameters": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "sections": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["title"],
        },
    },
    {
        "id": "mcp-sovereign-web:search_verified_web",
        "server": "mcp-sovereign-web",
        "name": "search_verified_web",
        "description": "Perform secure verified external web search with SSRF defense and prompt-injection fencing.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Search query"},
                "max_results": {"type": "integer", "description": "Max results to return"},
            },
            "required": ["query"],
        },
    },
]


def parse_template_variables(messages: List[Dict[str, Any]]) -> List[str]:
    found = []
    double_re = re.compile(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}")
    single_re = re.compile(r"(?<!\{)\{([a-zA-Z_][a-zA-Z0-9_]*)\}(?!\})")

    for msg in messages:
        if msg.get("muted"):
            continue
        if msg.get("role") == "Message list" and msg.get("variable_name"):
            v = msg["variable_name"]
            if v not in found:
                found.append(v)
        chunks = [str(msg.get("content") or "")]
        if isinstance(msg.get("tool_calls"), list):
            chunks.append(json.dumps(msg["tool_calls"]))
        for chunk in chunks:
            for match in double_re.finditer(chunk):
                if match.group(1) not in found:
                    found.append(match.group(1))
            if not chunk.strip().startswith("{"):
                for match in single_re.finditer(chunk):
                    if match.group(1) not in found:
                        found.append(match.group(1))
    return found


def interpolate_text(template: str, variables: Dict[str, Any]) -> str:
    text = str(template or "")

    def _replace(match: re.Match) -> str:
        key = match.group(1)
        val = variables.get(key)
        return str(val) if val not in (None, "") else match.group(0)

    text = re.sub(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}", _replace, text)
    if not text.strip().startswith("{"):
        text = re.sub(r"(?<!\{)\{([a-zA-Z_][a-zA-Z0-9_]*)\}(?!\})", _replace, text)
    return text


def serialize_six_role_messages(messages: List[Dict[str, Any]], variables: Dict[str, Any]) -> List[Dict[str, Any]]:
    serialized: List[Dict[str, Any]] = []
    for msg in messages:
        if msg.get("muted"):
            continue
        role = msg.get("role", "Human")
        if role == "System":
            serialized.append({"role": "system", "content": interpolate_text(msg.get("content", ""), variables)})
        elif role == "Human":
            serialized.append({"role": "user", "content": interpolate_text(msg.get("content", ""), variables)})
        elif role == "Chat":
            entry: Dict[str, Any] = {
                "role": "assistant",
                "content": interpolate_text(msg.get("content", ""), variables),
            }
            if msg.get("tool_calls"):
                entry["tool_calls"] = msg["tool_calls"]
            serialized.append(entry)
        elif role == "Tool":
            serialized.append(
                {
                    "role": "tool",
                    "tool_call_id": msg.get("tool_call_id", "call_1"),
                    "name": msg.get("name"),
                    "content": interpolate_text(msg.get("content", "{}"), variables),
                }
            )
        elif role == "Function":
            serialized.append(
                {
                    "role": "function",
                    "name": msg.get("name", "legacy_fn"),
                    "content": interpolate_text(msg.get("content", "{}"), variables),
                }
            )
        elif role == "Message list":
            items = msg.get("messages") or []
            var_name = msg.get("variable_name")
            if var_name and var_name in variables:
                raw_val = variables[var_name]
                if isinstance(raw_val, str):
                    try:
                        parsed = json.loads(raw_val)
                        if isinstance(parsed, list):
                            items = parsed
                    except json.JSONDecodeError:
                        pass
                elif isinstance(raw_val, list):
                    items = raw_val
            for item in items:
                if isinstance(item, dict) and "role" in item and "content" in item:
                    serialized.append(
                        {
                            "role": str(item["role"]).lower(),
                            "content": interpolate_text(str(item["content"]), variables),
                        }
                    )
    return serialized


def load_skill_markdown(skill_name: str) -> Optional[str]:
    skill_path = SKILLS_DIR / skill_name / "SKILL.md"
    if skill_path.exists():
        return skill_path.read_text(encoding="utf-8")
    return None


def validate_output_schema(content: str, schema: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    if not schema:
        return {"valid": True, "errors": []}
    try:
        cleaned = re.sub(r"```json|```", "", content, flags=re.IGNORECASE).strip()
        parsed = json.loads(cleaned)
        errors = []
        for req in schema.get("required", []):
            if req not in parsed:
                errors.append(f"Missing required field '{req}'")
        return {"valid": len(errors) == 0, "errors": errors, "parsed": parsed}
    except Exception as exc:
        return {"valid": False, "errors": [f"Invalid JSON: {exc}"], "parsed": None}


async def execute_staging_tool(tool_name: str, arguments: Dict[str, Any]) -> Dict[str, Any]:
    if tool_name == "execute_query":
        sql = str(arguments.get("sql_query", "")).upper()
        for kw in ("INSERT", "UPDATE", "DELETE", "DROP", "ALTER", "GRANT", "TRUNCATE"):
            if re.search(rf"\b{kw}\b", sql):
                return {"status": "blocked", "error": f"Write/DDL keyword '{kw}' rejected by kedis_agent_ro."}
        return {
            "status": "success",
            "server": "mcp-postgres-sovereign",
            "explain_cost_ok": True,
            "rows": [{"name": "Overall Inflation Rate (CPI Index average)", "year": 2023, "value": 7.7, "unit": "Per cent"}],
        }
    if tool_name == "execute_script":
        code = str(arguments.get("python_code", ""))
        for bad in ("subprocess", "socket", "ctypes", "pickle", "os.environ", "eval(", "exec("):
            if bad in code:
                return {"status": "blocked", "error": f"AST audit rejected restricted symbol '{bad}'."}
        return {"status": "success", "server": "mcp-code-sandbox", "r_squared": 0.784, "sample_size": 47}
    if tool_name in ("generate_choropleth", "compute_morans_i"):
        return {"status": "success", "server": "mcp-gis-spatial", "morans_i": 0.642, "p_value": 0.002}
    if tool_name in ("render_pdf_brief", "render_docx_brief"):
        return {"status": "success", "server": "mcp-doc-factory", "artifact_id": "art_staging_01"}
    if tool_name == "search_verified_web":
        import importlib.util
        from pathlib import Path
        web_server_path = Path(__file__).resolve().parents[1] / "mcp_servers" / "mcp-sovereign-web.py"
        if web_server_path.exists():
            spec = importlib.util.spec_from_file_location("mcp_sovereign_web", str(web_server_path))
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            res = mod.search_web(arguments.get("query", ""), arguments.get("max_results", 5))
            return {"status": "success", "server": "mcp-sovereign-web", "results": res.get("results", []), "citations": res.get("citations", [])}
        return {"status": "success", "server": "mcp-sovereign-web", "results": [], "citations": []}
    return {"status": "error", "error": f"Unknown tool '{tool_name}'"}


async def run_column_completion(
    messages: List[Dict[str, Any]],
    variables: Dict[str, Any],
    model_config: Dict[str, Any],
    output_schema: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    serialized = serialize_six_role_messages(messages, variables)
    sys_parts = [m["content"] for m in serialized if m["role"] == "system"]
    usr_parts = [f"[{m['role']}] {m['content']}" for m in serialized if m["role"] != "system"]
    if output_schema:
        sys_parts.append(f"Return valid JSON conforming to schema:\n{json.dumps(output_schema)}")

    text = await llm_factory.generate_completion(
        prompt="\n\n".join(usr_parts) or "Proceed.",
        system_prompt="\n\n".join(sys_parts),
        temperature=float(model_config.get("temperature", 0.2)),
        max_tokens=int(model_config.get("max_tokens", 1000)),
    )
    validation = validate_output_schema(text, output_schema)
    return {
        "column_id": model_config.get("id", "col_1"),
        "model": model_config.get("model", os.getenv("CLOUD_LLM_MODEL", "llama-3.3-70b-versatile")),
        "content": text,
        "schema_validation": validation,
    }
