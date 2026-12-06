"""
Verified Python Helper: KIPPRA Institutional Policy Brief Context Builder
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional


def generate_policy_brief_context(
    title: str,
    executive_summary: str,
    findings: List[Dict[str, Any]],
    recommendations: List[str],
    provenance_records: Optional[List[Dict[str, Any]]] = None,
    caveat_text: str = "",
) -> Dict[str, Any]:
    """Builds a structured KIPPRA brief context aligned with Vision 2030 & MTP IV."""
    return {
        "institution": "Kenya Institute for Public Policy Research and Analysis (KIPPRA)",
        "policy_framework": "Kenya Vision 2030 / MTP IV (2023–2027)",
        "title": title,
        "executive_summary": executive_summary,
        "content_sections": [
            *findings,
            {
                "heading": "Actionable Policy Recommendations",
                "body": " ".join(f"({idx + 1}) {rec}" for idx, rec in enumerate(recommendations)),
            },
        ],
        "provenance_records": provenance_records or [],
        "caveat_text": caveat_text,
    }
