"""
=============================================================================
KEDIS Scoped Vector/Hybrid Retrieval & Long+Wide Series Normalizer
=============================================================================
Wraps vector/keyword retrieval against `public.indicators` without any DDL
mutations. Enforces:
  - `is_hidden IS NOT TRUE` (NULL-safe)
  - Strict National vs. 47-County isolation
  - Multi-tier County resolution (accepts County, Sub-County, and Ward rows
    for county queries unless `strict_entity_level` is explicitly requested)
  - Merging long `(year, value)`, `series_json`, and wide columns `"2013"`..`"2030"`,
    separating `actual` (`year < 2025`) from `projection_or_target` (`>= 2025`)
=============================================================================
"""

from __future__ import annotations

import json
import math
import re
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

WIDE_YEAR_COLUMNS: Tuple[str, ...] = tuple(str(y) for y in range(2013, 2031))
PROJECTION_START_YEAR: int = 2025

SUBNATIONAL_TIERS = frozenset({"county", "sub-county", "subcounty", "ward"})

STOP_WORDS = frozenset({
    "a", "an", "the", "is", "are", "was", "were", "be", "in", "on", "at", "to",
    "for", "of", "with", "by", "from", "and", "or", "what", "which", "who",
    "where", "when", "why", "how", "show", "give", "tell", "find", "list",
    "analyze", "analyse", "analysis", "compare", "comparison", "summary",
    "descriptive", "spatial", "econometric", "regression", "ols", "trend",
    "kenya", "national", "county", "counties", "ward", "wards", "sub-county",
    "indicator", "indicators", "data", "dataset", "values", "value", "figure",
    "figures", "rate", "rates", "between", "over", "across", "during",
})


def _to_float(val: Any) -> Optional[float]:
    if val is None or val == "" or isinstance(val, bool):
        return None
    try:
        num = float(str(val).replace(",", "").strip())
        return num if math.isfinite(num) else None
    except (TypeError, ValueError):
        return None


def _norm_county(val: Optional[str]) -> str:
    if not val:
        return ""
    cleaned = re.sub(r"\s+county$", "", str(val).strip(), flags=re.IGNORECASE)
    return re.sub(r"\s+", " ", cleaned).strip().lower()


def _parse_embedding(raw: Any) -> Optional[List[float]]:
    if raw is None:
        return None
    if isinstance(raw, (list, tuple)):
        out: List[float] = []
        for item in raw:
            num = _to_float(item)
            if num is None:
                return None
            out.append(num)
        return out if out else None
    if isinstance(raw, str):
        stripped = raw.strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            parts = [p.strip() for p in stripped[1:-1].split(",") if p.strip()]
            out = []
            for p in parts:
                num = _to_float(p)
                if num is None:
                    return None
                out.append(num)
            return out if out else None
    return None


def _parse_series_json(raw: Any) -> Dict[int, float]:
    if not raw:
        return {}
    obj = raw
    if isinstance(obj, str):
        try:
            obj = json.loads(obj)
        except Exception:
            return {}
    if not isinstance(obj, dict):
        return {}

    parsed: Dict[int, float] = {}
    for k, v in obj.items():
        digits = re.sub(r"[^0-9]", "", str(k))
        if not digits:
            continue
        yr = int(digits)
        if yr < 1900 or yr > 2100:
            continue
        raw_val = v.get("value", v.get("val")) if isinstance(v, dict) else v
        num = _to_float(raw_val)
        if num is not None:
            parsed[yr] = num
    return parsed


def cosine_similarity(vec_a: Optional[Sequence[float]], vec_b: Optional[Sequence[float]]) -> float:
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 0.0
    dot = sum(float(a) * float(b) for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(float(a) * float(a) for a in vec_a))
    norm_b = math.sqrt(sum(float(b) * float(b) for b in vec_b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return max(0.0, min(1.0, dot / (norm_a * norm_b)))


def tokenize_query(text: str) -> List[str]:
    tokens = re.findall(r"[a-z0-9]+", (text or "").lower())
    return [t for t in tokens if len(t) >= 2 and t not in STOP_WORDS]


def compute_lexical_relevance(row: Dict[str, Any], metric_query: str) -> float:
    q = (metric_query or "").strip().lower()
    if not q:
        return 0.75

    q_tokens = tokenize_query(q)
    if not q_tokens:
        q_tokens = [t for t in re.findall(r"[a-z0-9]+", q) if len(t) >= 2]
    if not q_tokens:
        return 0.0

    name = str(row.get("name") or "").lower()
    sector = str(row.get("sector") or "").lower()
    sub_sector = str(row.get("sub_sector") or "").lower()
    desc = str(row.get("indicator_description") or "").lower()
    outcome = str(row.get("outcome") or "").lower()
    output_name = str(row.get("output_name") or "").lower()
    search_text = str(row.get("search_text") or "").lower()

    haystack_primary = f"{name} {sector} {sub_sector}"
    haystack_full = f"{haystack_primary} {desc} {outcome} {output_name} {search_text}"

    hits = 0.0
    for tok in q_tokens:
        if re.search(rf"\b{re.escape(tok)}", name):
            hits += 1.0
        elif tok in haystack_primary:
            hits += 0.85
        elif tok in haystack_full:
            hits += 0.65

    coverage = hits / len(q_tokens)
    phrase_bonus = 0.25 if len(q) >= 4 and (q in name or q in sector) else 0.0
    return min(1.0, round(coverage * 0.85 + phrase_bonus, 4))


def normalize_indicator_series(
    row: Dict[str, Any],
    *,
    year_from: Optional[int] = None,
    year_to: Optional[int] = None,
    projection_start_year: int = PROJECTION_START_YEAR,
) -> List[Dict[str, Any]]:
    """
    Merges long-format `(year, value)`, `series_json`, and wide columns
    `"2013"`..`"2030"` into chronological `series_points` tagged as `actual`
    or `projection_or_target`.
    """
    points_by_year: Dict[int, Dict[str, Any]] = {}

    # 1. Wide columns "2013".."2030"
    for col in WIDE_YEAR_COLUMNS:
        yr = int(col)
        if year_from is not None and yr < year_from:
            continue
        if year_to is not None and yr > year_to:
            continue
        val = _to_float(row.get(col))
        if val is not None:
            points_by_year[yr] = {
                "year": yr,
                "value": val,
                "series_type": "projection_or_target" if yr >= projection_start_year else "actual",
                "source_format": "wide",
            }

    # 2. JSON series map (`series_json` across 1960–2030 National or 2013–2030 County)
    for yr, val in _parse_series_json(row.get("series_json")).items():
        if year_from is not None and yr < year_from:
            continue
        if year_to is not None and yr > year_to:
            continue
        if yr not in points_by_year:
            points_by_year[yr] = {
                "year": yr,
                "value": val,
                "series_type": "projection_or_target" if yr >= projection_start_year else "actual",
                "source_format": "series_json",
            }

    # 3. Long format (year, value) takes precedence for the same year if valid
    raw_year = row.get("year")
    raw_val = _to_float(row.get("value"))
    if raw_year is not None and raw_val is not None:
        try:
            yr = int(raw_year)
            in_from = year_from is None or yr >= year_from
            in_to = year_to is None or yr <= year_to
            if in_from and in_to:
                points_by_year[yr] = {
                    "year": yr,
                    "value": raw_val,
                    "series_type": "projection_or_target" if yr >= projection_start_year else "actual",
                    "source_format": "long",
                }
        except (TypeError, ValueError):
            pass

    # 4. Fallback summary columns if no wide/json/long series points were present
    if not points_by_year:
        act_yr = row.get("latest_actual_year")
        act_val = _to_float(row.get("latest_actual_value"))
        if act_yr is not None and act_val is not None:
            try:
                yr = int(act_yr)
                if (year_from is None or yr >= year_from) and (year_to is None or yr <= year_to):
                    points_by_year[yr] = {
                        "year": yr,
                        "value": act_val,
                        "series_type": "projection_or_target" if yr >= projection_start_year else "actual",
                        "source_format": "summary_actual",
                    }
            except (TypeError, ValueError):
                pass

        tgt_yr = row.get("latest_target_year")
        tgt_val = _to_float(row.get("latest_target_value"))
        if tgt_yr is not None and tgt_val is not None:
            try:
                yr = int(tgt_yr)
                if yr not in points_by_year and (year_from is None or yr >= year_from) and (year_to is None or yr <= year_to):
                    points_by_year[yr] = {
                        "year": yr,
                        "value": tgt_val,
                        "series_type": "projection_or_target",
                        "source_format": "summary_target",
                    }
            except (TypeError, ValueError):
                pass

    return [points_by_year[y] for y in sorted(points_by_year.keys())]


def resolve_scope_match(
    row: Dict[str, Any],
    *,
    dataset_scope: str = "all",
    county_name: Optional[str] = None,
    county_code: Optional[str] = None,
    strict_entity_level: Optional[str] = None,
) -> bool:
    """
    Enforces `is_hidden != True`, National vs. 47-County isolation, county match,
    and optional `strict_entity_level` without assuming County rows are always
    stored at `entity_level = 'County'`.
    """
    if row.get("is_hidden") is True:
        return False

    raw_level = str(row.get("entity_level") or "").strip().lower()
    row_county_name = _norm_county(row.get("county_name"))
    row_county_code = str(row.get("county_code") or "").strip().lower()

    # Optional explicit single-tier constraint
    if strict_entity_level:
        req_level = strict_entity_level.strip().lower()
        effective_level = raw_level or ("national" if not row_county_code and not row_county_name else "")
        if effective_level != req_level:
            return False

    scope = (dataset_scope or "all").strip().lower()
    if scope == "national":
        is_national_level = (not raw_level or raw_level == "national")
        if not is_national_level:
            return False
        if row_county_code or row_county_name:
            return False
    elif scope == "county":
        is_subnational = (
            raw_level in SUBNATIONAL_TIERS
            or bool(row_county_code)
            or bool(row_county_name)
        )
        if not is_subnational or raw_level == "national":
            return False

    if county_code:
        req_code = str(county_code).strip().lower()
        if row_county_code != req_code:
            return False

    if county_name:
        req_county = _norm_county(county_name)
        if req_county:
            if row_county_name != req_county and req_county not in row_county_name:
                return False

    return True


def build_scope_label(row: Dict[str, Any]) -> str:
    level = str(row.get("entity_level") or "National").strip() or "National"
    parts = [level]
    if row.get("county_name"):
        parts.append(str(row["county_name"]).strip())
    if row.get("subcounty_name"):
        parts.append(str(row["subcounty_name"]).strip())
    if row.get("ward_name"):
        parts.append(str(row["ward_name"]).strip())
    return " / ".join(parts)


class ScopedIndicatorRetriever:
    """
    Non-destructive hybrid vector + lexical retriever around `public.indicators`.
    Supports:
      - In-memory/test row collections
      - Supabase client (`supabase.rpc('search_indicators_scoped', ...)` or `.from_('indicators')`)
      - Custom async/sync query provider callable
    """

    def __init__(
        self,
        *,
        db_client: Any = None,
        rows: Optional[Iterable[Dict[str, Any]]] = None,
        embedder: Optional[Callable[[str], Optional[List[float]]]] = None,
        min_relevance: float = 0.25,
    ) -> None:
        self.db = db_client
        self.static_rows = list(rows) if rows is not None else None
        self.embedder = embedder
        self.min_relevance = min_relevance

    def _get_query_embedding(self, metric_query: str) -> Optional[List[float]]:
        if not self.embedder or not metric_query:
            return None
        try:
            emb = self.embedder(metric_query)
            return list(emb) if emb else None
        except Exception:
            return None

    def _fetch_raw_rows(
        self,
        *,
        metric_query: str,
        query_embedding: Optional[List[float]],
        dataset_scope: str,
        county_name: Optional[str],
        county_code: Optional[str],
        strict_entity_level: Optional[str],
        indicator_id: Optional[str],
        year_from: Optional[int],
        year_to: Optional[int],
        limit: int,
    ) -> List[Dict[str, Any]]:
        if self.static_rows is not None:
            return list(self.static_rows)

        if self.db is None:
            return []

        # Custom injected repository adapter
        if callable(self.db):
            return list(
                self.db(
                    metric_query=metric_query,
                    query_embedding=query_embedding,
                    dataset_scope=dataset_scope,
                    county_name=county_name,
                    county_code=county_code,
                    strict_entity_level=strict_entity_level,
                    indicator_id=indicator_id,
                    year_from=year_from,
                    year_to=year_to,
                    limit=limit,
                )
                or []
            )

        # Supabase Python client path (read-only RPC then NULL-safe guarded select fallback)
        if hasattr(self.db, "rpc"):
            try:
                resp = self.db.rpc(
                    "search_indicators_scoped",
                    {
                        "p_metric_query": metric_query or None,
                        "p_query_embedding": query_embedding,
                        "p_dataset_scope": dataset_scope or "all",
                        "p_county": county_code or county_name,
                        "p_strict_entity_level": strict_entity_level,
                        "p_indicator_id": indicator_id,
                        "p_year_from": year_from or 2013,
                        "p_year_to": year_to or 2030,
                        "p_limit": limit,
                    },
                ).execute()
                data = getattr(resp, "data", None)
                if isinstance(data, list) and data:
                    return data
            except Exception:
                pass

        if hasattr(self.db, "table") or hasattr(self.db, "from_"):
            try:
                tbl = self.db.from_("indicators") if hasattr(self.db, "from_") else self.db.table("indicators")
                cols = (
                    "id, indicator_id, name, pillar, sector, sub_sector, year, value, unit, "
                    "source_mcda, spi, is_verified, fair_score, is_hidden, entity_level, "
                    "county_code, county_name, subcounty_code, subcounty_name, ward_code, ward_name, "
                    "indicator_description, outcome, output_name, baseline_year, baseline_value, "
                    + ", ".join(f'"{y}"' for y in WIDE_YEAR_COLUMNS)
                )
                q = tbl.select(cols).not_.is_("is_hidden", "true")
                if indicator_id:
                    q = q.eq("indicator_id", indicator_id)
                if strict_entity_level:
                    q = q.ilike("entity_level", strict_entity_level)
                if county_code:
                    q = q.eq("county_code", county_code)
                elif county_name:
                    q = q.ilike("county_name", f"%{_norm_county(county_name)}%")
                resp = q.limit(max(limit * 4, 200)).execute()
                return list(getattr(resp, "data", None) or [])
            except Exception:
                return []

        return []

    def retrieve(
        self,
        *,
        metric_query: str = "",
        dataset_scope: str = "all",
        county_name: Optional[str] = None,
        county_code: Optional[str] = None,
        strict_entity_level: Optional[str] = None,
        indicator_id: Optional[str] = None,
        year_from: Optional[int] = None,
        year_to: Optional[int] = None,
        limit: int = 80,
    ) -> Dict[str, Any]:
        query_embedding = self._get_query_embedding(metric_query)
        raw_rows = self._fetch_raw_rows(
            metric_query=metric_query,
            query_embedding=query_embedding,
            dataset_scope=dataset_scope,
            county_name=county_name,
            county_code=county_code,
            strict_entity_level=strict_entity_level,
            indicator_id=indicator_id,
            year_from=year_from,
            year_to=year_to,
            limit=limit,
        )

        # Group observations belonging to the same indicator + administrative unit
        grouped: Dict[Tuple[str, str, str, str, str], Dict[str, Any]] = {}

        for row in raw_rows:
            if not resolve_scope_match(
                row,
                dataset_scope=dataset_scope,
                county_name=county_name,
                county_code=county_code,
                strict_entity_level=strict_entity_level,
            ):
                continue

            if indicator_id and str(row.get("indicator_id") or "") != str(indicator_id):
                continue

            lex_score = compute_lexical_relevance(row, metric_query)
            row_emb = _parse_embedding(row.get("embedding"))
            vec_score = (
                cosine_similarity(query_embedding, row_emb)
                if query_embedding is not None and row_emb is not None
                else _to_float(row.get("vector_similarity")) or 0.0
            )
            pre_score = _to_float(row.get("relevance_score"))

            if query_embedding is not None and row_emb is not None and metric_query:
                relevance = round(0.60 * vec_score + 0.40 * lex_score, 4)
            elif query_embedding is not None and row_emb is not None:
                relevance = round(vec_score, 4)
            elif pre_score is not None and metric_query:
                relevance = max(lex_score, min(1.0, pre_score))
            else:
                relevance = lex_score

            threshold = 0.0 if (indicator_id or not (metric_query or "").strip()) else self.min_relevance
            if relevance < threshold:
                continue

            series_points = normalize_indicator_series(row, year_from=year_from, year_to=year_to)
            if not series_points:
                continue

            ind_id = str(row.get("indicator_id") or row.get("name") or "")
            unit_key = (
                ind_id,
                str(row.get("entity_level") or "National"),
                str(row.get("county_code") or row.get("county_name") or ""),
                str(row.get("subcounty_code") or row.get("subcounty_name") or ""),
                str(row.get("ward_code") or row.get("ward_name") or ""),
            )

            if unit_key not in grouped:
                spi = row.get("spi") or row.get("indicator_id_spi")
                scope_label = build_scope_label(row)
                grouped[unit_key] = {
                    "id": row.get("id"),
                    "indicator_id": ind_id,
                    "spi": spi,
                    "name": row.get("name") or ind_id,
                    "pillar": row.get("pillar"),
                    "sector": row.get("sector"),
                    "sub_sector": row.get("sub_sector"),
                    "unit": row.get("unit_canonical") or row.get("unit") or "",
                    "unit_canonical": row.get("unit_canonical") or row.get("unit") or "",
                    "aggregation_rule": row.get("aggregation_rule"),
                    "source_mcda": row.get("source_mcda") or row.get("data_source") or "KNBS",
                    "entity_level": row.get("entity_level") or "National",
                    "county_code": row.get("county_code"),
                    "county_name": row.get("county_name"),
                    "subcounty_name": row.get("subcounty_name"),
                    "ward_name": row.get("ward_name"),
                    "scope_label": scope_label,
                    "is_verified": bool(row.get("is_verified", True)),
                    "fair_score": row.get("fair_score"),
                    "indicator_description": row.get("indicator_description"),
                    "relevance_score": relevance,
                    "vector_similarity": round(vec_score, 4),
                    "lexical_score": round(lex_score, 4),
                    "citation": f"[SPI: {spi or 'N/A'} | indicator_id: {ind_id} | {scope_label}]",
                    "_points_by_year": {},
                }

            entry = grouped[unit_key]
            entry["relevance_score"] = max(entry["relevance_score"], relevance)
            for pt in series_points:
                yr = pt["year"]
                existing = entry["_points_by_year"].get(yr)
                if existing is None or pt["source_format"] == "long":
                    entry["_points_by_year"][yr] = pt

        indicators: List[Dict[str, Any]] = []
        for entry in grouped.values():
            pts_map = entry.pop("_points_by_year")
            ordered_pts = [pts_map[y] for y in sorted(pts_map.keys())]
            entry["series_points"] = ordered_pts
            entry["actual_points"] = [p for p in ordered_pts if p["series_type"] == "actual"]
            entry["projection_points"] = [p for p in ordered_pts if p["series_type"] == "projection_or_target"]
            indicators.append(entry)

        indicators.sort(
            key=lambda x: (x["relevance_score"], 1 if x["is_verified"] else 0, len(x["series_points"])),
            reverse=True,
        )
        indicators = indicators[:limit]

        abstained = len(indicators) == 0
        abstain_reason = None
        if abstained:
            scope_desc = f"scope='{dataset_scope}'"
            if county_name:
                scope_desc += f", county='{county_name}'"
            if strict_entity_level:
                scope_desc += f", strict_entity_level='{strict_entity_level}'"
            abstain_reason = (
                f"No matching non-hidden indicators in `public.indicators` passed relevance and scope checks "
                f"({scope_desc}, query='{metric_query or indicator_id or ''}')."
            )

        return {
            "matched_rows": len(indicators),
            "indicators": indicators,
            "abstained": abstained,
            "abstain_reason": abstain_reason,
            "scope_applied": {
                "dataset_scope": dataset_scope,
                "county_name": county_name,
                "county_code": county_code,
                "strict_entity_level": strict_entity_level,
                "year_from": year_from,
                "year_to": year_to,
                "metric_query": metric_query,
                "indicator_id": indicator_id,
            },
        }