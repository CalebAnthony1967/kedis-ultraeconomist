"""
=============================================================================
KEDIS Deterministic Statistical, Econometric & Spatial Analytics Engine
=============================================================================
Computes all quantitative outputs deterministically in Python (pure stdlib)
before LLM synthesis so AlphaEconomist never invents arithmetic:
  - Descriptive: n_obs, latest_year, latest_value, mean, median, std, min,
                 max, yoy_change, cagr_pct (with actual vs projection separation)
  - Spatial:     unit ranking, county-vs-national gap, spread_max_minus_min,
                 IQR, top_to_bottom_ratio, and aggregation_rule safety
  - Econometric: bivariate OLS (overlapping years across 2+ indicators) or
                 linear time-trend OLS (1 indicator with >= 3 historical pts)
                 returning n, intercept_beta0, slope_beta1, se_beta1,
                 t_stat_beta1, r_squared, pearson_r, and explicit caveats
=============================================================================
"""

from __future__ import annotations

import math
import re
import statistics
from typing import Any, Dict, List, Optional, Tuple

_NON_ADDITIVE_RULES = {"AVERAGE", "WEIGHTED_AVG", "NONE", "AVG", "RATIO", "INDEX"}
_NON_ADDITIVE_UNIT_RE = re.compile(r"\b(%|per\s*cent|percent|rate|ratio|index|score|share)\b", re.IGNORECASE)


def _round(val: Optional[float], digits: int = 4) -> Optional[float]:
    if val is None or not math.isfinite(val):
        return None
    return round(float(val), digits)


def _quantile(sorted_vals: List[float], q: float) -> float:
    n = len(sorted_vals)
    if n == 0:
        return 0.0
    if n == 1:
        return float(sorted_vals[0])
    pos = (n - 1) * q
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return float(sorted_vals[lo])
    frac = pos - lo
    return float(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac)


def _is_summable(aggregation_rule: Optional[str], unit: Optional[str]) -> bool:
    rule = str(aggregation_rule or "").strip().upper()
    if rule == "SUM":
        return True
    if rule in _NON_ADDITIVE_RULES:
        return False
    if unit and _NON_ADDITIVE_UNIT_RE.search(str(unit)):
        return False
    return True


def _select_points(indicator: Dict[str, Any], include_projections: bool = False) -> List[Dict[str, Any]]:
    pts = list(indicator.get("series_points") or [])
    if not pts:
        return []
    if include_projections:
        return sorted(pts, key=lambda p: p["year"])
    actuals = [p for p in pts if p.get("series_type") == "actual"]
    return sorted(actuals if actuals else pts, key=lambda p: p["year"])


def compute_descriptive_stats(
    indicators: List[Dict[str, Any]],
    *,
    include_projections: bool = False,
) -> Dict[str, Any]:
    per_indicator: List[Dict[str, Any]] = []

    for ind in indicators:
        all_pts = sorted(list(ind.get("series_points") or []), key=lambda p: p["year"])
        actual_pts = [p for p in all_pts if p.get("series_type") == "actual"]
        proj_pts = [p for p in all_pts if p.get("series_type") == "projection_or_target"]

        target_pts = all_pts if include_projections else (actual_pts if actual_pts else proj_pts)
        vals = [float(p["value"]) for p in target_pts if p.get("value") is not None]
        if not vals:
            continue

        latest = target_pts[-1]
        earliest = target_pts[0]
        prev = target_pts[-2] if len(target_pts) >= 2 else None

        yoy_change = (float(latest["value"]) - float(prev["value"])) if prev is not None else None

        cagr_pct: Optional[float] = None
        span_years = int(latest["year"]) - int(earliest["year"])
        if span_years > 0 and float(earliest["value"]) > 0 and float(latest["value"]) > 0:
            cagr_pct = ((float(latest["value"]) / float(earliest["value"])) ** (1.0 / span_years) - 1.0) * 100.0

        std_val = statistics.stdev(vals) if len(vals) >= 2 else 0.0
        agg_rule = ind.get("aggregation_rule")
        unit_str = ind.get("unit") or ""

        per_indicator.append({
            "indicator_id": ind.get("indicator_id"),
            "spi": ind.get("spi"),
            "name": ind.get("name"),
            "unit": unit_str,
            "aggregation_rule": agg_rule,
            "summable_across_units": _is_summable(agg_rule, unit_str),
            "scope": ind.get("scope_label") or ind.get("entity_level") or "National",
            "series_basis": "combined" if include_projections else ("actual" if actual_pts else "projection_or_target"),
            "n_obs": len(vals),
            "earliest_year": int(earliest["year"]),
            "earliest_value": _round(float(earliest["value"])),
            "latest_year": int(latest["year"]),
            "latest_value": _round(float(latest["value"])),
            "mean": _round(statistics.mean(vals)),
            "median": _round(statistics.median(vals)),
            "std": _round(std_val),
            "min": _round(min(vals)),
            "max": _round(max(vals)),
            "yoy_change": _round(yoy_change),
            "cagr_pct": _round(cagr_pct),
            "projection_summary": {
                "n_obs": len(proj_pts),
                "years": [int(p["year"]) for p in proj_pts],
                "latest_year": int(proj_pts[-1]["year"]) if proj_pts else None,
                "latest_value": _round(float(proj_pts[-1]["value"])) if proj_pts else None,
                "points": [{"year": int(p["year"]), "value": _round(float(p["value"]))} for p in proj_pts],
            },
        })

    return {
        "series_count": len(per_indicator),
        "indicators": per_indicator,
    }


def compute_spatial_analysis(
    indicators: List[Dict[str, Any]],
    *,
    national_benchmark: Optional[float] = None,
) -> Dict[str, Any]:
    unit_entries: List[Dict[str, Any]] = []

    for ind in indicators:
        pts = _select_points(ind, include_projections=False)
        if not pts:
            continue
        latest = pts[-1]
        val = float(latest["value"])

        unit_name = (
            ind.get("ward_name")
            or ind.get("subcounty_name")
            or ind.get("county_name")
            or ind.get("scope_label")
            or "Kenya (National)"
        )

        diff_nat = (val - float(national_benchmark)) if national_benchmark is not None else None
        pct_diff_nat = (
            ((val - float(national_benchmark)) / abs(float(national_benchmark))) * 100.0
            if national_benchmark not in (None, 0)
            else None
        )

        unit_entries.append({
            "unit_name": unit_name,
            "entity_level": ind.get("entity_level") or "National",
            "county_name": ind.get("county_name"),
            "subcounty_name": ind.get("subcounty_name"),
            "ward_name": ind.get("ward_name"),
            "indicator_id": ind.get("indicator_id"),
            "spi": ind.get("spi"),
            "indicator_name": ind.get("name"),
            "latest_year": int(latest["year"]),
            "latest_value": _round(val),
            "unit": ind.get("unit") or "",
            "aggregation_rule": ind.get("aggregation_rule"),
            "diff_from_national": _round(diff_nat),
            "pct_diff_from_national": _round(pct_diff_nat),
        })

    unit_entries.sort(key=lambda u: u["latest_value"] if u["latest_value"] is not None else float("-inf"), reverse=True)
    for idx, entry in enumerate(unit_entries, start=1):
        entry["rank"] = idx

    vals = sorted(float(u["latest_value"]) for u in unit_entries if u["latest_value"] is not None)
    if not vals:
        return {
            "unit_count": 0,
            "summable_across_units": False,
            "total_sum_across_units": None,
            "rankings": [],
            "spread_max_minus_min": None,
            "iqr": None,
            "top_to_bottom_ratio": None,
        }

    min_v = vals[0]
    max_v = vals[-1]
    spread = max_v - min_v
    q1 = _quantile(vals, 0.25)
    q3 = _quantile(vals, 0.75)
    iqr = q3 - q1
    ratio = (max_v / min_v) if min_v > 0 else None
    summable = all(_is_summable(u.get("aggregation_rule"), u.get("unit")) for u in unit_entries)

    return {
        "unit_count": len(unit_entries),
        "national_benchmark": _round(national_benchmark) if national_benchmark is not None else None,
        "summable_across_units": summable,
        "total_sum_across_units": _round(sum(vals)) if summable else None,
        "spread_max_minus_min": _round(spread),
        "iqr": _round(iqr),
        "q1": _round(q1),
        "q3": _round(q3),
        "top_to_bottom_ratio": _round(ratio),
        "rankings": unit_entries,
    }


def _ols_bivariate(xs: List[float], ys: List[float]) -> Optional[Dict[str, Any]]:
    n = len(xs)
    if n < 3 or len(ys) != n:
        return None

    mean_x = sum(xs) / n
    mean_y = sum(ys) / n
    sxx = sum((x - mean_x) ** 2 for x in xs)
    syy = sum((y - mean_y) ** 2 for y in ys)
    sxy = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys))

    if sxx == 0.0:
        return None

    beta1 = sxy / sxx
    beta0 = mean_y - beta1 * mean_x

    residuals = [y - (beta0 + beta1 * x) for x, y in zip(xs, ys)]
    rss = sum(r * r for r in residuals)
    dof = n - 2
    s2 = rss / dof if dof > 0 else 0.0
    se_beta1 = math.sqrt(s2 / sxx) if s2 >= 0 else 0.0
    t_stat = (beta1 / se_beta1) if se_beta1 > 0 else None

    r_squared = (1.0 - (rss / syy)) if syy > 0 else 1.0
    r_squared = max(0.0, min(1.0, r_squared))
    pearson_r = (sxy / math.sqrt(sxx * syy)) if (sxx > 0 and syy > 0) else 0.0

    caveat_parts = [
        "OLS captures linear statistical association only and does NOT establish causal direction."
    ]
    if n < 30:
        caveat_parts.append(f"Small sample size (n={n} < 30); interpret standard errors and t-statistics cautiously.")

    return {
        "n": n,
        "intercept_beta0": _round(beta0, 6),
        "slope_beta1": _round(beta1, 6),
        "se_beta1": _round(se_beta1, 6),
        "t_stat_beta1": _round(t_stat, 4),
        "r_squared": _round(r_squared, 4),
        "pearson_r": _round(pearson_r, 4),
        "caveat": " ".join(caveat_parts),
    }


def compute_econometric_analysis(indicators: List[Dict[str, Any]]) -> Dict[str, Any]:
    if not indicators:
        return {"status": "insufficient_data", "reason": "No indicators provided for econometric estimation."}

    if len(indicators) >= 2:
        best_pair: Optional[Tuple[Dict[str, Any], Dict[str, Any], List[int], List[float], List[float]]] = None
        for i in range(len(indicators)):
            pts_x = _select_points(indicators[i], include_projections=False)
            map_x = {int(p["year"]): float(p["value"]) for p in pts_x}
            for j in range(i + 1, len(indicators)):
                if indicators[i].get("indicator_id") == indicators[j].get("indicator_id") and (
                    indicators[i].get("scope_label") == indicators[j].get("scope_label")
                ):
                    continue
                pts_y = _select_points(indicators[j], include_projections=False)
                map_y = {int(p["year"]): float(p["value"]) for p in pts_y}
                common_years = sorted(set(map_x.keys()) & set(map_y.keys()))
                if len(common_years) >= 3:
                    if best_pair is None or len(common_years) > len(best_pair[2]):
                        xs = [map_x[y] for y in common_years]
                        ys = [map_y[y] for y in common_years]
                        best_pair = (indicators[i], indicators[j], common_years, xs, ys)

        if best_pair is not None:
            ind_x, ind_y, years, xs, ys = best_pair
            ols = _ols_bivariate(xs, ys)
            if ols is not None:
                return {
                    "status": "ok",
                    "mode": "bivariate_ols",
                    "x_indicator": {
                        "indicator_id": ind_x.get("indicator_id"),
                        "spi": ind_x.get("spi"),
                        "name": ind_x.get("name"),
                        "unit": ind_x.get("unit"),
                    },
                    "y_indicator": {
                        "indicator_id": ind_y.get("indicator_id"),
                        "spi": ind_y.get("spi"),
                        "name": ind_y.get("name"),
                        "unit": ind_y.get("unit"),
                    },
                    "overlapping_years": years,
                    **ols,
                }

    for ind in indicators:
        pts = _select_points(ind, include_projections=False)
        if len(pts) >= 3:
            xs = [float(p["year"]) for p in pts]
            ys = [float(p["value"]) for p in pts]
            ols = _ols_bivariate(xs, ys)
            if ols is not None:
                return {
                    "status": "ok",
                    "mode": "time_trend_ols",
                    "indicator": {
                        "indicator_id": ind.get("indicator_id"),
                        "spi": ind.get("spi"),
                        "name": ind.get("name"),
                        "unit": ind.get("unit"),
                        "scope": ind.get("scope_label"),
                    },
                    "years": [int(p["year"]) for p in pts],
                    **ols,
                }

    return {
        "status": "insufficient_data",
        "reason": "At least 3 historical observations (or 3 overlapping years across two indicators) are required for OLS regression.",
    }


def run_deterministic_analytics(
    indicators: List[Dict[str, Any]],
    *,
    analysis_type: str = "summary",
    national_benchmark: Optional[float] = None,
) -> Dict[str, Any]:
    if not indicators:
        return {}

    atype = (analysis_type or "summary").strip().lower()
    result: Dict[str, Any] = {
        "analysis_type": atype,
        "descriptive": compute_descriptive_stats(indicators, include_projections=False),
    }

    if atype == "spatial" or len(indicators) >= 2:
        result["spatial"] = compute_spatial_analysis(indicators, national_benchmark=national_benchmark)

    if atype == "econometric":
        result["econometric"] = compute_econometric_analysis(indicators)

    return result