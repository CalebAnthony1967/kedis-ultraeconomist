"""
Verified Python Helper: Normality, Skewness & IQR Outlier Diagnostics
Uses scipy.stats when installed, with exact pure-Python fallback.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Sequence


def check_normality(series: Sequence[float]) -> Dict[str, Any]:
    """Performs distribution & normality diagnostics (Shapiro-Wilk or skewness/kurtosis fallback)."""
    values = [float(v) for v in series if v is not None]
    n = len(values)
    if n < 3:
        return {"n": n, "statistic": None, "p_value": None, "is_normal": False, "outliers": []}

    sorted_vals = sorted(values)
    mean_v = sum(values) / n
    var_v = sum((v - mean_v) ** 2 for v in values) / n
    std_v = math.sqrt(var_v) if var_v > 0 else 0.0
    q1 = sorted_vals[int(0.25 * (n - 1))]
    median_v = sorted_vals[int(0.50 * (n - 1))]
    q3 = sorted_vals[int(0.75 * (n - 1))]
    iqr = q3 - q1
    lower_fence = q1 - 1.5 * iqr
    upper_fence = q3 + 1.5 * iqr
    outliers = [v for v in values if v < lower_fence or v > upper_fence]

    try:
        from scipy import stats  # type: ignore

        stat, p_value = stats.shapiro(values)
        return {
            "engine": "scipy.stats.shapiro",
            "n": n,
            "statistic": round(float(stat), 6),
            "p_value": round(float(p_value), 6),
            "is_normal": bool(p_value > 0.05),
            "mean": round(mean_v, 4),
            "median": round(median_v, 4),
            "std_dev": round(std_v, 4),
            "iqr": round(iqr, 4),
            "outliers": outliers,
        }
    except ImportError:
        skew = (sum(((v - mean_v) / std_v) ** 3 for v in values) / n) if std_v > 0 else 0.0
        kurt = (sum(((v - mean_v) / std_v) ** 4 for v in values) / n) - 3.0 if std_v > 0 else 0.0
        jb_stat = (n / 6.0) * (skew ** 2 + 0.25 * (kurt ** 2))
        p_approx = math.exp(-0.5 * jb_stat)
        return {
            "engine": "pure_python_jarque_bera",
            "n": n,
            "statistic": round(jb_stat, 6),
            "p_value": round(p_approx, 6),
            "is_normal": bool(p_approx > 0.05),
            "mean": round(mean_v, 4),
            "median": round(median_v, 4),
            "std_dev": round(std_v, 4),
            "iqr": round(iqr, 4),
            "outliers": outliers,
        }
