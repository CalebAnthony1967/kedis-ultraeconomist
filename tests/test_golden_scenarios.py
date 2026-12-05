"""Automated 6 Golden Scenarios verification suite for Python backend agents, HITL gates, and analytics."""

from __future__ import annotations

import asyncio
import unittest

from analytics_rag.analytics import compute_spatial_analysis
from backend.app.agents.alpha_economist.graph import AlphaEconomistAgentGraph
from backend.app.agents.data_explorer.graph import DataExplorerAgentGraph
from backend.app.api.agent_router import (
    execute_agent_turn,
    handoff_agent_surface,
    resume_agent_turn,
)
from backend.app.harness.hitl_gates import hitl_gates


class _MockDBClient:
    """In-memory mock Postgres client implementing the queries used by PostgresSovereignMCP."""

    def __init__(self) -> None:
        self.indicators = [
            {
                "id": "ind-nat-cpi",
                "indicator_id": "KE_NAT_CPI_INFLATION",
                "spi": "KEDIS-SPI-NAT-CPI",
                "name": "Annual Headline CPI Inflation Rate",
                "pillar": "Economic",
                "sector": "Macroeconomic",
                "canonical_sector": "Macroeconomic",
                "year": 2024,
                "value": 4.5,
                "unit": "Per cent",
                "aggregation_rule": "AVERAGE",
                "source_mcda": "KNBS",
                "entity_level": "National",
                "granularity_tier": "national",
                "county_code": None,
                "county_name": None,
                "is_verified": True,
                "is_hidden": False,
                "2023": 7.7,
                "2024": 4.5,
            },
            {
                "id": "ind-mombasa-ward-sb",
                "indicator_id": "KE_MOMBASA_SKILLED_BIRTH",
                "spi": "KEDIS-SPI-001-SB",
                "name": "Proportion of births attended by skilled health personnel",
                "pillar": "Social",
                "sector": "Health",
                "canonical_sector": "Health",
                "year": 2023,
                "value": 84.5,
                "unit": "Per cent",
                "aggregation_rule": "WEIGHTED_AVG",
                "source_mcda": "Mombasa County APR",
                "entity_level": "Ward",
                "granularity_tier": "ward",
                "county_code": "001",
                "county_name": "Mombasa",
                "subcounty_name": "Mvita",
                "ward_name": "Tononoka",
                "is_verified": True,
                "is_hidden": False,
            },
        ]
        self.policy_chunks = [
            {
                "id": "doc-1",
                "document_id": "KIPPRA-PB-2024-09",
                "title": "Inflation Dynamics and Monetary Policy in Kenya",
                "publication_year": 2024,
                "page_number": 5,
                "handle": "123456789/2409",
                "chunk_text": "Tight monetary policy and food supply resilience moderated inflation to 4.5% in 2024.",
                "source_url": "https://repository.kippra.or.ke/handle/123456789/2409",
                "similarity": 0.91,
            }
        ]
        self.guidelines = [
            {
                "id": "guide-1",
                "title": "KIPPRA Policy Brief Guidelines",
                "section_heading": "Standard Sections",
                "chunk_text": (
                    "Include Executive Summary, Empirical Evidence with SPI citations, "
                    "Policy Implications under Vision 2030 and MTP IV, and Actionable Recommendations."
                ),
            }
        ]

    async def search_indicators(self, query: str = "", county_name=None, strict_entity_level=None, **_kwargs):
        q = (query or "").lower()
        out = []
        for row in self.indicators:
            if row.get("is_hidden"):
                continue
            if strict_entity_level and str(row.get("entity_level") or "").lower() != str(strict_entity_level).lower():
                continue
            if county_name:
                if str(row.get("county_name") or "").lower() != str(county_name).lower():
                    continue
            else:
                if str(row.get("entity_level") or "").lower() != "national":
                    continue
            hay = f"{row['name']} {row['sector']} {row['pillar']}".lower()
            tokens = [t for t in q.split() if len(t) > 2 and t not in {"what", "the", "kenya", "mombasa", "rate", "for"}]
            if not tokens or any(tok in hay for tok in tokens):
                out.append(dict(row))
        return out

    async def execute_readonly(self, sql_query: str, params=None):
        sql_lower = (sql_query or "").lower()
        param0 = str(params[0]).lower() if params else ""
        matched = []
        for row in self.indicators:
            if row.get("is_hidden"):
                continue
            if "county_name" in sql_lower and param0:
                if str(row.get("county_name") or "").lower() != param0:
                    continue
            elif "entity_level" in sql_lower and param0:
                if str(row.get("entity_level") or "").lower() != param0:
                    continue
            matched.append(dict(row))
        return {"rows": matched}

    async def rpc_search_kippra_repo(
        self,
        query: str = "",
        query_embedding=None,
        collection=None,
        year_min=None,
        limit: int = 8,
    ):
        q = (query or "").lower()
        if "guideline" in q or "policy brief" in q or "style" in q:
            return list(self.guidelines)[:limit]
        return list(self.policy_chunks)[:limit]

    async def search_kippra_repository_chunks(self, query: str = "", limit: int = 4, **_kwargs):
        return await self.rpc_search_kippra_repo(query=query, limit=limit)

    async def get_kippra_guidelines(self, query: str = "", limit: int = 4):
        return list(self.guidelines)[:limit]


class _NoopRepoMCP:
    def search(self, *args, **kwargs):
        return []

    async def search_kippra_repository(self, *args, **kwargs):
        return {"results": []}


class TestGoldenScenariosPython(unittest.TestCase):
    def setUp(self) -> None:
        self.mock_db = _MockDBClient()
        self.explorer = DataExplorerAgentGraph(db_client=self.mock_db)
        self.economist = AlphaEconomistAgentGraph(db_client=self.mock_db, live_repo_client=_NoopRepoMCP())

    def test_scenario_1_isolation_and_strict_abstention(self) -> None:
        # Missing metric in Turkana -> abstains with zero National leakage
        turkana_out = asyncio.run(
            self.explorer.run(
                {
                    "thread_id": "py-golden-1",
                    "original_query": "What is the geothermal megawatt output in Turkana?",
                    "seed_records": [],
                }
            )
        )
        self.assertTrue(len(turkana_out["retrieved_records"]) == 0)
        self.assertIn("Abstaining", turkana_out["answer"])
        self.assertEqual(turkana_out["citations"], [])

        # Mombasa sub-national query resolves Ward row without forcing County level
        mombasa_out = asyncio.run(
            self.explorer.run(
                {
                    "thread_id": "py-golden-1b",
                    "original_query": "What is the skilled birth attendance in Mombasa?",
                    "seed_records": [dict(self.mock_db.indicators[1])],
                }
            )
        )
        self.assertEqual(len(mombasa_out["retrieved_records"]), 1)
        self.assertEqual(mombasa_out["retrieved_records"][0]["county_name"], "Mombasa")

    def test_scenario_2_working_memory_continuity(self) -> None:
        turn1 = asyncio.run(
            execute_agent_turn(
                {
                    "surface": "data_explorer",
                    "thread_id": "py-golden-2",
                    "query": "Analyze skilled birth attendance in Mombasa",
                    "seed_records": [dict(self.mock_db.indicators[1])],
                    "active_artifacts": ["Mombasa Ward Series"],
                }
            )
        )
        self.assertEqual(turn1["thread_id"], "py-golden-2")
        self.assertIn("Mombasa Ward Series", turn1.get("active_artifacts") or [])
        self.assertTrue(len(turn1.get("citations") or []) >= 1)

        turn2 = asyncio.run(
            execute_agent_turn(
                {
                    "surface": "alpha_economist",
                    "thread_id": "py-golden-2",
                    "query": "Summarize trends there in 2023",
                }
            )
        )
        self.assertEqual(turn2["thread_id"], "py-golden-2")
        self.assertIn("Mombasa Ward Series", turn2.get("active_artifacts") or [])

    def test_scenario_3_aggregation_guard_blocks_rate_summation(self) -> None:
        county_series = [
            {
                "indicator_id": "IND_POV",
                "spi": "KEDIS-SPI-POV-001",
                "name": "Poverty Rate",
                "unit": "Per cent",
                "aggregation_rule": "AVERAGE",
                "entity_level": "County",
                "county_name": "Mombasa",
                "series_points": [{"year": 2024, "value": 27.5, "series_type": "actual"}],
            },
            {
                "indicator_id": "IND_POV",
                "spi": "KEDIS-SPI-POV-047",
                "name": "Poverty Rate",
                "unit": "Per cent",
                "aggregation_rule": "AVERAGE",
                "entity_level": "County",
                "county_name": "Nairobi",
                "series_points": [{"year": 2024, "value": 16.5, "series_type": "actual"}],
            },
        ]
        spatial = compute_spatial_analysis(county_series)
        self.assertFalse(spatial["summable_across_units"])
        self.assertIsNone(spatial["total_sum_across_units"])
        self.assertEqual(spatial["spread_max_minus_min"], 11.0)

    def test_scenario_4_direct_qa_spi_citations_no_table_dump(self) -> None:
        cpi_row = dict(self.mock_db.indicators[0])
        direct_out = asyncio.run(
            self.explorer.run(
                {
                    "thread_id": "py-golden-4",
                    "original_query": "What is Kenya annual CPI inflation rate in 2024?",
                    "seed_records": [cpi_row],
                }
            )
        )
        ans = direct_out["answer"]
        self.assertIn("[SPI: KEDIS-SPI-NAT-CPI | indicator_id: KE_NAT_CPI_INFLATION", ans)
        self.assertNotIn("| Indicator |", ans)

    def test_scenario_5_kippra_guideline_formatting_for_policy_brief(self) -> None:
        self.assertTrue(self.economist._wants_kippra_guidelines("Draft a KIPPRA policy brief on inflation"))
        guidelines = asyncio.run(self.economist._retrieve_kippra_guidelines("inflation policy brief"))
        self.assertGreaterEqual(len(guidelines), 1)

        brief_out = asyncio.run(
            self.economist.run(
                {
                    "thread_id": "py-golden-5",
                    "original_query": "Draft a formal KIPPRA policy brief on inflation in Kenya",
                    "seed_records": [dict(self.mock_db.indicators[0])],
                    "seed_policy_chunks": list(self.mock_db.policy_chunks),
                }
            )
        )
        self.assertTrue(len(brief_out.get("citations") or []) >= 1)
        self.assertIn("4.5", brief_out["answer"])

    def test_scenario_6_gate2_sha256_tamper_protection_and_handoff(self) -> None:
        sql = "SELECT * FROM county_indicators WHERE entity_level = 'Ward'"
        params = {"county": "Mombasa"}
        gate2 = hitl_gates.gate_2_data_governance(
            thread_id="py-golden-6",
            checkpoint_id="cp-6",
            operation_type="ward_microdata_export",
            sql_query=sql,
            row_count=5,
            parameters=params,
        )
        self.assertEqual(gate2["gate"], 2)
        valid_hash = gate2["action_hash"]

        # Mutated row_count (5 -> 50) MUST raise PermissionError
        with self.assertRaises(PermissionError):
            asyncio.run(
                resume_agent_turn(
                    {
                        "thread_id": "py-golden-6",
                        "checkpoint_id": "cp-6",
                        "surface": "data_explorer",
                        "decision": "approved",
                        "action_hash": valid_hash,
                        "operation_type": "ward_microdata_export",
                        "sql_query": sql,
                        "row_count": 50,
                        "parameters": params,
                        "seed_records": [dict(self.mock_db.indicators[1])],
                    }
                )
            )

        # Valid unmutated Gate 2 approval resumes cleanly
        resumed = asyncio.run(
            resume_agent_turn(
                {
                    "thread_id": "py-golden-6",
                    "checkpoint_id": "cp-6",
                    "surface": "data_explorer",
                    "decision": "approved",
                    "action_hash": valid_hash,
                    "operation_type": "ward_microdata_export",
                    "sql_query": sql,
                    "row_count": 5,
                    "parameters": params,
                    "seed_records": [dict(self.mock_db.indicators[1])],
                }
            )
        )
        self.assertEqual(resumed["status"], "success")
        self.assertEqual(resumed["resumed_from_hash"], valid_hash)

        # Cross-surface handoff Data Explorer -> AlphaEconomist preserves working memory & artifacts
        handoff_out = asyncio.run(
            handoff_agent_surface(
                {
                    "thread_id": "py-golden-6",
                    "source_surface": "data_explorer",
                    "target_surface": "alpha_economist",
                    "active_artifacts": ["Mombasa Ward Chart"],
                    "citations": ["[SPI: KEDIS-SPI-001-SB | indicator_id: KE_MOMBASA_SKILLED_BIRTH | Mombasa]"],
                    "seed_records": [dict(self.mock_db.indicators[1])],
                }
            )
        )
        self.assertEqual(handoff_out["handoff_from"], "data_explorer")
        self.assertIn("Mombasa Ward Chart", handoff_out.get("active_artifacts") or [])
        self.assertTrue(len(handoff_out.get("citations") or []) >= 1)


if __name__ == "__main__":
    unittest.main()
