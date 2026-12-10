"""Scoped vector/hybrid retrieval, deterministic analytics, and AlphaEconomist RAG orchestration."""

from .analytics import (
    compute_descriptive_stats,
    compute_econometric_analysis,
    compute_spatial_analysis,
    run_deterministic_analytics,
)
from .orchestrator import AlphaEconomistRAGOrchestrator
from .retrieval import (
    PROJECTION_START_YEAR,
    WIDE_YEAR_COLUMNS,
    ScopedIndicatorRetriever,
    normalize_indicator_series,
    resolve_scope_match,
)

__all__ = [
    "WIDE_YEAR_COLUMNS",
    "PROJECTION_START_YEAR",
    "normalize_indicator_series",
    "resolve_scope_match",
    "ScopedIndicatorRetriever",
    "compute_descriptive_stats",
    "compute_spatial_analysis",
    "compute_econometric_analysis",
    "run_deterministic_analytics",
    "AlphaEconomistRAGOrchestrator",
]
