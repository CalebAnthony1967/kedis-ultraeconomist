"""
=============================================================================
KEDIS Sovereign Dual-Mode LLM Provider Factory
=============================================================================
Modes:
  - 'cloud' (Active Initial Mode): Routes planner, economist, judge, and
    embedding calls to Cloud LLM APIs (Groq, HuggingFace, OpenAI-compatible)
    via env vars (`CLOUD_LLM_PROVIDER`, `CLOUD_LLM_API_KEY`,
    `CLOUD_PLANNER_MODEL`, `CLOUD_ECONOMIST_MODEL`, `CLOUD_JUDGE_MODEL`).
  - 'local' (Sovereign On-Premises - Commented Out): Full OpenAI-compatible
    vLLM + OpenVINO + TEI pipeline implemented and strictly commented out
    under `# [LOCAL_LLM_PIPELINE - UNCOMMENT WHEN LOCAL INFERENCE SERVER IS READY]`.

Data Sovereignty Invariant:
  Never forwards raw multi-thousand-row SQL result sets to Cloud LLM prompts.
=============================================================================
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional

logger = logging.getLogger("KEDIS.LLMProvider")

_SECRET_PATTERNS = [
    re.compile(r"\bgsk_[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"\bhf_[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{20,}\b"),
    re.compile(r"\bsk-(?:proj-|svcacct-|live-|test-|ant-[a-z0-9-]+-|or-v1-)?[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{22,}\b"),
    re.compile(r"\bsbp_[A-Za-z0-9]{20,}\b"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\b(Authorization\s*:\s*Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*", re.IGNORECASE),
    re.compile(r"\b(Bearer\s+)(?:gsk_|hf_|AIza|sk-|ghp_|eyJ)[A-Za-z0-9._~+/-]{12,}=*", re.IGNORECASE),
    re.compile(
        r"\b((?:GROQ_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|HF_TOKEN|OPENAI_API_KEY|OPENROUTER_API_KEY|CLOUD_LLM_API_KEY|SUPABASE_SERVICE_ROLE_KEY|api[_-]?key|secret[_-]?key)\s*[:=]\s*['\"]?)([A-Za-z0-9._:/@+-]{12,})(['\"]?)",
        re.IGNORECASE,
    ),
]


def redact_secrets(text: str) -> str:
    if not isinstance(text, str) or not text:
        return text
    out = text
    for idx, rx in enumerate(_SECRET_PATTERNS):
        if idx in (8, 9):
            out = rx.sub(r"\1[REDACTED_API_KEY]", out)
        elif idx == 10:
            out = rx.sub(r"\1[REDACTED_API_KEY]\3", out)
        else:
            out = rx.sub("[REDACTED_API_KEY]", out)
    return out


def redact_secrets_deep(value: Any, depth: int = 0) -> Any:
    if depth > 8 or value is None:
        return value
    if isinstance(value, str):
        return redact_secrets(value)
    if isinstance(value, list):
        return [redact_secrets_deep(v, depth + 1) for v in value]
    if isinstance(value, dict):
        return {
            k: ("[REDACTED_API_KEY]" if re.match(r"^(api_?key|secret|password|authorization|hf_token|groq_api_key|gemini_api_key|openai_api_key|service_role_key)$", str(k), re.IGNORECASE) and isinstance(v, str) and v.strip() else redact_secrets_deep(v, depth + 1))
            for k, v in value.items()
        }
    return value


class LLMProviderFactory:
    """Routes completion and embedding calls across Cloud and (standby) Local providers."""

    MAX_RAW_ROWS_IN_PROMPT = 25

    def __init__(self) -> None:
        self.mode = os.getenv("LLM_MODE", "cloud").strip().lower()
        self.cloud_provider = os.getenv("CLOUD_LLM_PROVIDER", "groq").strip().lower()
        self.cloud_api_key = (
            os.getenv("CLOUD_LLM_API_KEY")
            or os.getenv("GROQ_API_KEY")
            or os.getenv("OPENAI_API_KEY")
            or os.getenv("HF_TOKEN")
            or ""
        )
        self.planner_model = os.getenv("CLOUD_PLANNER_MODEL", os.getenv("CLOUD_LLM_MODEL", "llama-3.3-70b-versatile"))
        self.economist_model = os.getenv("CLOUD_ECONOMIST_MODEL", os.getenv("CLOUD_LLM_MODEL", "llama-3.3-70b-versatile"))
        self.judge_model = os.getenv("CLOUD_JUDGE_MODEL", os.getenv("CLOUD_LLM_MODEL", "llama-3.3-70b-versatile"))
        self.embedding_model = os.getenv("CLOUD_EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
        logger.info("Initialized LLMProviderFactory in mode=%s provider=%s", self.mode, self.cloud_provider)

    def resolve_model_for_role(self, role: str = "economist") -> str:
        role_key = (role or "economist").strip().lower()
        if role_key == "planner":
            return self.planner_model
        if role_key == "judge":
            return self.judge_model
        return self.economist_model

    @classmethod
    def enforce_prompt_sovereignty(cls, payload: Dict[str, Any]) -> Dict[str, Any]:
        """Strips oversized raw SQL row arrays before forwarding any context to Cloud LLMs."""
        sanitized: Dict[str, Any] = {}
        for k, v in (payload or {}).items():
            if k in ("raw_rows", "sql_rows", "dataframe_rows") and isinstance(v, list):
                sanitized[f"{k}_summary"] = f"[{len(v)} rows stripped for Data Sovereignty; cite artifact_id instead]"
            elif isinstance(v, list) and len(v) > cls.MAX_RAW_ROWS_IN_PROMPT:
                sanitized[k] = v[: cls.MAX_RAW_ROWS_IN_PROMPT]
                sanitized[f"{k}_truncated_count"] = len(v) - cls.MAX_RAW_ROWS_IN_PROMPT
            else:
                sanitized[k] = v
        return sanitized

    async def generate_completion(
        self,
        prompt: str,
        system_prompt: str = "",
        temperature: float = 0.2,
        max_tokens: int = 1000,
        role: str = "economist",
        json_mode: bool = False,
        timeout_sec: float = 25.0,
    ) -> str:
        if self.mode == "cloud":
            return await asyncio.to_thread(
                self._generate_cloud_sync,
                prompt,
                system_prompt,
                temperature,
                max_tokens,
                role,
                json_mode,
                timeout_sec,
            )
        if self.mode == "local":
            # ================================================================
            # [LOCAL_LLM_PIPELINE - UNCOMMENT WHEN LOCAL INFERENCE SERVER IS READY]
            # return await asyncio.to_thread(
            #     self._generate_local_sync,
            #     prompt,
            #     system_prompt,
            #     temperature,
            #     max_tokens,
            #     role,
            #     json_mode,
            #     timeout_sec,
            # )
            # ================================================================
            raise NotImplementedError(
                "Local LLM pipeline is commented out under [LOCAL_LLM_PIPELINE]. "
                "Set LLM_MODE=cloud or uncomment the local vLLM/OpenVINO adapter."
            )
        raise ValueError(f"Unsupported LLM_MODE: {self.mode}")

    async def generate_json(
        self,
        prompt: str,
        system_prompt: str = "",
        role: str = "planner",
        temperature: float = 0.0,
        max_tokens: int = 600,
    ) -> Dict[str, Any]:
        raw = await self.generate_completion(
            prompt=prompt,
            system_prompt=system_prompt,
            temperature=temperature,
            max_tokens=max_tokens,
            role=role,
            json_mode=True,
        )
        cleaned = raw.replace("```json", "").replace("```", "").strip()
        try:
            parsed = json.loads(cleaned)
            return parsed if isinstance(parsed, dict) else {"result": parsed}
        except json.JSONDecodeError:
            start = cleaned.find("{")
            end = cleaned.rfind("}")
            if start >= 0 and end > start:
                try:
                    return json.loads(cleaned[start : end + 1])
                except json.JSONDecodeError:
                    pass
            return {"raw_text": raw, "parse_error": True}

    async def generate_embedding(self, text: str) -> List[float]:
        if self.mode == "cloud":
            return await asyncio.to_thread(self._embedding_cloud_sync, text)
        if self.mode == "local":
            # ================================================================
            # [LOCAL_LLM_PIPELINE - UNCOMMENT WHEN LOCAL INFERENCE SERVER IS READY]
            # return await asyncio.to_thread(self._embedding_local_sync, text)
            # ================================================================
            raise NotImplementedError("Local embedding pipeline is commented out under [LOCAL_LLM_PIPELINE].")
        raise ValueError(f"Unsupported LLM_MODE: {self.mode}")

    # ------------------------------------------------------------------------
    # ACTIVE CLOUD ADAPTERS
    # ------------------------------------------------------------------------
    def _resolve_cloud_endpoint_and_key(self) -> tuple[str, str]:
        if self.cloud_provider == "openai":
            return (
                os.getenv("CLOUD_OPENAI_BASE_URL", "https://api.openai.com/v1/chat/completions"),
                os.getenv("OPENAI_API_KEY") or self.cloud_api_key,
            )
        if self.cloud_provider == "huggingface":
            return (
                os.getenv("CLOUD_HF_BASE_URL", "https://router.huggingface.co/v1/chat/completions"),
                os.getenv("HF_TOKEN") or self.cloud_api_key,
            )
        return (
            os.getenv("CLOUD_GROQ_BASE_URL", "https://api.groq.com/openai/v1/chat/completions"),
            os.getenv("GROQ_API_KEY") or self.cloud_api_key,
        )

    def _generate_cloud_sync(
        self,
        prompt: str,
        system_prompt: str,
        temperature: float,
        max_tokens: int,
        role: str,
        json_mode: bool,
        timeout_sec: float,
    ) -> str:
        url, api_key = self._resolve_cloud_endpoint_and_key()
        if not api_key or api_key.startswith(("gsk_...", "sk-...", "hf_...")):
            return "[KEDIS Sovereign Fallback] Cloud API key not configured; deterministic fallback active."

        messages: List[Dict[str, str]] = []
        if system_prompt:
            messages.append({"role": "system", "content": system_prompt})
        messages.append({"role": "user", "content": prompt})

        payload: Dict[str, Any] = {
            "model": self.resolve_model_for_role(role),
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if json_mode:
            payload["response_format"] = {"type": "json_object"}

        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "KEDIS-Sovereign-Platform/2.0",
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout_sec) as response:
                data = json.loads(response.read().decode("utf-8"))
                return redact_secrets(data["choices"][0]["message"]["content"])
        except (urllib.error.URLError, KeyError, IndexError, TimeoutError) as exc:
            safe_err = redact_secrets(str(exc))
            logger.warning("Cloud LLM request failed (%s): %s", self.cloud_provider, safe_err)
            return f"[KEDIS Sovereign Fallback] Cloud inference unavailable: {safe_err}"

    def _embedding_cloud_sync(self, text: str) -> List[float]:
        hf_token = os.getenv("HF_TOKEN") or os.getenv("CLOUD_LLM_API_KEY") or ""
        if not hf_token or hf_token.startswith("hf_..."):
            return [0.0] * 384

        url = f"https://api-inference.huggingface.co/pipeline/feature-extraction/{self.embedding_model}"
        headers = {"Authorization": f"Bearer {hf_token}", "Content-Type": "application/json"}
        req = urllib.request.Request(
            url,
            data=json.dumps({"inputs": text[:2000]}).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=15.0) as response:
                res = json.loads(response.read().decode("utf-8"))
                if isinstance(res, list) and res:
                    vec = res[0] if isinstance(res[0], list) else res
                    if len(vec) == 384:
                        return [float(x) for x in vec]
                return [0.0] * 384
        except Exception as exc:
            logger.warning("Cloud embedding request failed: %s", exc)
            return [0.0] * 384

    # ========================================================================
    # [LOCAL_LLM_PIPELINE - UNCOMMENT WHEN LOCAL INFERENCE SERVER IS READY]
    #
    # def _resolve_local_endpoint_and_model(self, role: str) -> tuple[str, str]:
    #     backend = os.getenv("LOCAL_LLM_BACKEND", "vllm").strip().lower()
    #     if backend == "openvino" or role == "judge":
    #         base_url = os.getenv("LOCAL_OPENVINO_BASE_URL", "http://localhost:8001/v1").rstrip("/")
    #         model = os.getenv("LOCAL_JUDGE_MODEL", "Qwen/Qwen2.5-3B-Instruct-Q4_K_M")
    #         return f"{base_url}/chat/completions", model
    #     base_url = os.getenv("LOCAL_VLLM_BASE_URL", "http://localhost:8000/v1").rstrip("/")
    #     model = (
    #         os.getenv("LOCAL_PLANNER_MODEL", "Qwen/Qwen2.5-32B-Instruct")
    #         if role == "planner"
    #         else os.getenv("LOCAL_ECONOMIST_MODEL", "Qwen/Qwen2.5-32B-Instruct")
    #     )
    #     return f"{base_url}/chat/completions", model
    #
    # def _generate_local_sync(
    #     self,
    #     prompt: str,
    #     system_prompt: str,
    #     temperature: float,
    #     max_tokens: int,
    #     role: str,
    #     json_mode: bool,
    #     timeout_sec: float,
    # ) -> str:
    #     url, model = self._resolve_local_endpoint_and_model(role)
    #     messages = []
    #     if system_prompt:
    #         messages.append({"role": "system", "content": system_prompt})
    #     messages.append({"role": "user", "content": prompt})
    #     payload: Dict[str, Any] = {
    #         "model": model,
    #         "messages": messages,
    #         "temperature": temperature,
    #         "max_tokens": max_tokens,
    #     }
    #     if json_mode:
    #         payload["response_format"] = {"type": "json_object"}
    #     req = urllib.request.Request(
    #         url,
    #         data=json.dumps(payload).encode("utf-8"),
    #         headers={"Content-Type": "application/json"},
    #         method="POST",
    #     )
    #     with urllib.request.urlopen(req, timeout=timeout_sec) as response:
    #         res_data = json.loads(response.read().decode("utf-8"))
    #         return res_data["choices"][0]["message"]["content"]
    #
    # def _embedding_local_sync(self, text: str) -> List[float]:
    #     url = os.getenv("LOCAL_EMBEDDING_URL", "http://localhost:8080/embed")
    #     req = urllib.request.Request(
    #         url,
    #         data=json.dumps({"inputs": text[:2000]}).encode("utf-8"),
    #         headers={"Content-Type": "application/json"},
    #         method="POST",
    #     )
    #     with urllib.request.urlopen(req, timeout=15.0) as response:
    #         res = json.loads(response.read().decode("utf-8"))
    #         return res[0] if isinstance(res, list) and res and isinstance(res[0], list) else res
    # ========================================================================


llm_factory = LLMProviderFactory()
