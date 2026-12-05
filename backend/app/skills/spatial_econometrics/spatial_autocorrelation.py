"""
Verified Python Helper: Getis-Ord Gi* Hotspot Analysis
Uses esda/libpysal when installed, with exact pure-Python fallback.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence


def compute_hotspots(
    values: Sequence[float],
    w: Optional[List[List[float]]] = None,
) -> Dict[str, Any]:
    """Computes Getis-Ord Gi* spatial hotspot z-scores across wards/counties."""
    vals = [float(v) for v in values]
    n = len(vals)
    if n < 3:
        return {"z_scores": [], "p_values": [], "requires_gate_3_signoff": True}

    try:
        import numpy as np  # type: ignore
        from esda.getisord import G_Local  # type: ignore

        if w is not None:
            g_local = G_Local(np.array(vals), w, transform="R")
            return {
                "engine": "esda.G_Local",
                "z_scores": [round(float(z), 4) for z in g_local.Zs.tolist()],
                "p_values": [round(float(p), 6) for p in g_local.p_z.tolist()],
                "requires_gate_3_signoff": n < 30,
            }
    except ImportError:
        pass

    # Pure-Python row-standardized chain/queen fallback
    if w is None:
        w = [[0.0] * n for _ in range(n)]
        for i in range(n):
            nbrs = [j for j in (i - 1, i + 1) if 0 <= j < n]
            for j in nbrs:
                w[i][j] = 1.0 / len(nbrs)

    mean_v = sum(vals) / n
    std_v = math.sqrt(sum((v - mean_v) ** 2 for v in vals) / n) or 1.0
    z_scores: List[float] = []
    p_values: List[float] = []
    for i in range(n):
        row_w = [1.0 if i == j else float(w[i][j]) for j in range(n)]
        sum_w = sum(row_w)
        sum_w2 = sum(wt * wt for wt in row_w)
        num = sum(row_w[j] * vals[j] for j in range(n)) - mean_v * sum_w
        denom = std_v * math.sqrt(max(1e-9, ((n * sum_w2) - (sum_w ** 2)) / max(n - 1, 1)))
        z_i = num / denom if denom > 0 else 0.0
        p_i = math.erfc(abs(z_i) / math.sqrt(2.0))
        z_scores.append(round(z_i, 4))
        p_values.append(round(p_i, 6))

    return {
        "engine": "pure_python_getis_ord",
        "z_scores": z_scores,
        "p_values": p_values,
        "requires_gate_3_signoff": n < 30,
    }
