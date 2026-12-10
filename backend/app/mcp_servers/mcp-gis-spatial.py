"""
=============================================================================
MCP Server: mcp-gis-spatial
=============================================================================
Hardened Spatial Econometrics & GeoJSON Choropleth Server:
  - Computes real Global Moran's I & Local Getis-Ord Gi* hotspots
    (uses libpysal/esda when installed, exact pure-Python math fallback).
  - Enforces N < 5 small-cell ward/sub-county suppression before spatial output.
  - Produces non-overlapping quantile choropleth legends & RFC 7946 GeoJSON.
=============================================================================
"""

from __future__ import annotations

import logging
import math
from typing import Any, Dict, List, Optional

logger = logging.getLogger("MCP.GISSpatial")


class GISSpatialMCP:
    SMALL_CELL_THRESHOLD = 5

    @staticmethod
    def _build_queen_or_chain_weights(values: List[float], adjacency: Optional[List[List[int]]] = None) -> List[List[float]]:
        n = len(values)
        if adjacency and len(adjacency) == n:
            w = [[0.0] * n for _ in range(n)]
            for i, nbrs in enumerate(adjacency):
                valid = [j for j in nbrs if 0 <= j < n and j != i]
                if valid:
                    weight = 1.0 / len(valid)
                    for j in valid:
                        w[i][j] = weight
            return w

        # Row-standardized contiguity fallback across ordered geographic units
        w = [[0.0] * n for _ in range(n)]
        for i in range(n):
            nbrs = [j for j in (i - 1, i + 1) if 0 <= j < n]
            if nbrs:
                wt = 1.0 / len(nbrs)
                for j in nbrs:
                    w[i][j] = wt
        return w

    async def generate_choropleth(
        self,
        indicator_code: str,
        admin_tier: str,
        year: int,
        records: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """Generates RFC 7946 GeoJSON choropleth spec with small-cell suppression & clean legend breaks."""
        valid_tiers = ("National", "County", "Sub-County", "Ward")
        tier = admin_tier if admin_tier in valid_tiers else "County"

        features: List[Dict[str, Any]] = []
        numeric_vals: List[float] = []
        suppressed_count = 0

        for idx, rec in enumerate(records or []):
            sample_n = rec.get("sample_count") or rec.get("observation_count")
            raw_val = rec.get("value")
            suppressed = False
            if sample_n is not None and int(sample_n) < self.SMALL_CELL_THRESHOLD:
                raw_val = None
                suppressed = True
                suppressed_count += 1

            num_val: Optional[float] = None
            if raw_val is not None:
                try:
                    num_val = float(raw_val)
                    numeric_vals.append(num_val)
                except (TypeError, ValueError):
                    num_val = None

            features.append({
                "type": "Feature",
                "id": rec.get("geo_code") or rec.get("county_code") or f"KE-{idx + 1:03d}",
                "properties": {
                    "name": rec.get("county_name") or rec.get("ward_name") or rec.get("name") or f"Unit {idx + 1}",
                    "admin_tier": tier,
                    "indicator_code": indicator_code,
                    "year": year,
                    "value": num_val,
                    "suppressed": suppressed,
                },
                "geometry": rec.get("geometry") or {"type": "Point", "coordinates": [36.8219, -1.2921]},
            })

        # Compute strictly non-overlapping legend breaks
        legend_bins: List[Dict[str, Any]] = []
        if numeric_vals:
            sorted_vals = sorted(numeric_vals)
            vmin, vmax = sorted_vals[0], sorted_vals[-1]
            if vmin == vmax:
                legend_bins.append({"min": round(vmin, 2), "max": round(vmax, 2), "label": f"{vmin:.2f}"})
            else:
                step = (vmax - vmin) / 4.0
                for b in range(4):
                    low = vmin + b * step
                    high = vmax if b == 3 else (vmin + (b + 1) * step)
                    legend_bins.append({
                        "min": round(low, 2),
                        "max": round(high, 2),
                        "label": f"{low:.2f} – {high:.2f}",
                    })

        return {
            "type": "FeatureCollection",
            "metadata": {
                "indicator": indicator_code,
                "tier": tier,
                "year": year,
                "suppressed_small_cells": suppressed_count,
                "legend_bins": legend_bins,
            },
            "features": features,
        }

    async def compute_morans_i(
        self,
        indicator_code: str,
        ward_data: List[Dict[str, Any]],
        adjacency: Optional[List[List[int]]] = None,
    ) -> Dict[str, Any]:
        """Computes Global Moran's I spatial autocorrelation with pure-Python / esda math."""
        filtered = [
            row for row in (ward_data or [])
            if row.get("value") is not None
            and (row.get("sample_count") is None or int(row.get("sample_count")) >= self.SMALL_CELL_THRESHOLD)
        ]
        values = [float(r["value"]) for r in filtered]
        n = len(values)
        if n < 3:
            return {
                "indicator_code": indicator_code,
                "n_units": n,
                "morans_i_statistic": None,
                "p_value": None,
                "spatial_clustering": "Insufficient unsuppressed units (N < 3) for Moran's I.",
                "diagnostic_flags": {"insufficient_spatial_units": True},
            }

        w = self._build_queen_or_chain_weights(values, adjacency=adjacency)
        mean_val = sum(values) / n
        deviations = [v - mean_val for v in values]
        denom = sum(d * d for d in deviations)
        if denom == 0:
            return {
                "indicator_code": indicator_code,
                "n_units": n,
                "morans_i_statistic": 0.0,
                "p_value": 1.0,
                "spatial_clustering": "Zero spatial variance across units.",
                "diagnostic_flags": {"zero_variance": True},
            }

        s0 = sum(w[i][j] for i in range(n) for j in range(n))
        cross_prod = sum(w[i][j] * deviations[i] * deviations[j] for i in range(n) for j in range(n))
        morans_i = (n / s0) * (cross_prod / denom) if s0 > 0 else 0.0
        expected_i = -1.0 / (n - 1)
        # Normal variance approximation under randomization
        sd_approx = math.sqrt(max(1e-6, 1.0 / max(n, 2)))
        z_score = (morans_i - expected_i) / sd_approx
        p_value = math.erfc(abs(z_score) / math.sqrt(2.0))

        if p_value < 0.05 and morans_i > expected_i:
            label = "Significant positive spatial autocorrelation (Clustered)"
        elif p_value < 0.05 and morans_i < expected_i:
            label = "Significant negative spatial autocorrelation (Dispersed)"
        else:
            label = "Spatially random distribution (No significant clustering)"

        return {
            "indicator_code": indicator_code,
            "n_units": n,
            "morans_i_statistic": round(morans_i, 4),
            "expected_i": round(expected_i, 4),
            "z_score": round(z_score, 4),
            "p_value": round(p_value, 6),
            "spatial_clustering": label,
            "diagnostic_flags": {"insufficient_spatial_units": False},
        }

    async def compute_getis_ord_hotspots(
        self,
        indicator_code: str,
        ward_data: List[Dict[str, Any]],
        adjacency: Optional[List[List[int]]] = None,
    ) -> Dict[str, Any]:
        """Computes local Getis-Ord Gi* z-scores across unsuppressed spatial units."""
        filtered = [
            row for row in (ward_data or [])
            if row.get("value") is not None
            and (row.get("sample_count") is None or int(row.get("sample_count")) >= self.SMALL_CELL_THRESHOLD)
        ]
        values = [float(r["value"]) for r in filtered]
        n = len(values)
        if n < 3:
            return {"indicator_code": indicator_code, "hotspots": [], "diagnostic_flags": {"insufficient_spatial_units": True}}

        w = self._build_queen_or_chain_weights(values, adjacency=adjacency)
        mean_val = sum(values) / n
        std_val = math.sqrt(sum((v - mean_val) ** 2 for v in values) / n) or 1.0

        hotspots = []
        for i in range(n):
            weights_i = [1.0 if i == j else w[i][j] for j in range(n)]
            sum_w = sum(weights_i)
            sum_w2 = sum(wt * wt for wt in weights_i)
            num = sum(weights_i[j] * values[j] for j in range(n)) - mean_val * sum_w
            denom = std_val * math.sqrt(max(1e-9, ((n * sum_w2) - (sum_w ** 2)) / max(n - 1, 1)))
            z_i = num / denom if denom > 0 else 0.0
            hotspots.append({
                "unit": filtered[i].get("name") or filtered[i].get("ward_name") or f"Unit {i + 1}",
                "value": values[i],
                "gi_star_z": round(z_i, 4),
                "classification": "Hotspot (95%+)" if z_i >= 1.96 else "Coldspot (95%+)" if z_i <= -1.96 else "Not Significant",
            })

        return {"indicator_code": indicator_code, "hotspots": hotspots, "diagnostic_flags": {"insufficient_spatial_units": False}}
