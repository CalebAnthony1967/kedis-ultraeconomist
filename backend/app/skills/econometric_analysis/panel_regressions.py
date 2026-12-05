"""
Verified Python Helper: Panel Fixed Effects & Econometric Regression
Supports pandas/linearmodels when installed, with clean pure-Python within-estimator fallback.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List


def run_panel_fixed_effects(
    data: Any,
    dependent_var: str,
    exog_vars: List[str],
    entity_col: str = "county_code",
    time_col: str = "year",
) -> Dict[str, Any]:
    """
    Estimates entity-demeaned (fixed-effects) regression with diagnostic checks.
    Accepts either a pandas DataFrame or a list of row dicts.
    """
    try:
        import pandas as pd  # type: ignore
        from linearmodels.panel import PanelOLS  # type: ignore

        df = data if isinstance(data, pd.DataFrame) else pd.DataFrame(data)
        panel_df = df.set_index([entity_col, time_col])
        mod = PanelOLS(panel_df[dependent_var], panel_df[exog_vars], entity_effects=True, time_effects=True)
        res = mod.fit(cov_type="robust")
        return {
            "engine": "linearmodels.PanelOLS",
            "n_obs": int(res.nobs),
            "r_squared_within": round(float(res.rsquared_within), 6),
            "params": {str(k): round(float(v), 6) for k, v in res.params.items()},
            "pvalues": {str(k): round(float(v), 6) for k, v in res.pvalues.items()},
            "requires_gate_3_signoff": bool(res.nobs < 30 or res.rsquared_within < 0.15),
        }
    except ImportError:
        rows = list(data) if not isinstance(data, dict) else [data]
        if len(rows) < 3 or not exog_vars:
            raise ValueError("Panel regression requires >= 3 observations and at least 1 explanatory variable.")

        x_col = exog_vars[0]
        # Within-entity demeaning across county_code
        by_entity: Dict[str, List[tuple[float, float]]] = {}
        for r in rows:
            if r.get(dependent_var) is None or r.get(x_col) is None:
                continue
            key = str(r.get(entity_col, "KE"))
            by_entity.setdefault(key, []).append((float(r[x_col]), float(r[dependent_var])))

        dx, dy = [], []
        for pairs in by_entity.values():
            mx = sum(p[0] for p in pairs) / len(pairs)
            my = sum(p[1] for p in pairs) / len(pairs)
            for xi, yi in pairs:
                dx.append(xi - mx)
                dy.append(yi - my)

        sxx = sum(v * v for v in dx)
        syy = sum(v * v for v in dy)
        sxy = sum(a * b for a, b in zip(dx, dy))
        beta = (sxy / sxx) if sxx > 0 else 0.0
        residuals = [yi - beta * xi for xi, yi in zip(dx, dy)]
        rss = sum(r * r for r in residuals)
        r2_within = (1.0 - rss / syy) if syy > 0 else 0.0
        se = math.sqrt((rss / max(len(dx) - len(by_entity) - 1, 1)) / sxx) if sxx > 0 else 0.0
        t_val = beta / se if se > 0 else 0.0
        p_val = math.erfc(abs(t_val) / math.sqrt(2.0))

        return {
            "engine": "pure_python_within_fe",
            "n_obs": len(dx),
            "entities": len(by_entity),
            "r_squared_within": round(r2_within, 6),
            "params": {x_col: round(beta, 6)},
            "pvalues": {x_col: round(p_val, 6)},
            "requires_gate_3_signoff": bool(len(dx) < 30 or r2_within < 0.15),
        }
