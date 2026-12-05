"""KEDIS Module 2 Evaluators, Automations & Alerts Suite."""

from backend.app.evaluators.catalog import (
    EVALUATOR_SECTIONS,
    EVALUATOR_TEMPLATES,
    get_template_by_slug,
    list_templates_by_section,
)

__all__ = [
    "EVALUATOR_SECTIONS",
    "EVALUATOR_TEMPLATES",
    "get_template_by_slug",
    "list_templates_by_section",
]
