"""Unit tests for KEDIS Scoped Vector/Hybrid Retrieval & Deterministic Analytical RAG."""

from __future__ import annotations

import unittest

from analytics_rag import (
    AlphaEconomistRAGOrchestrator,
    ScopedIndicatorRetriever,
    compute_descriptive_stats,
    compute_econometric_analysis,
    compute_spatial_analysis,
    normalize_indicator_series,
)
from prompts.system_prompts import (
    ALPHAECONOMIST_SYSTEM_PROMPT,
    EPISTEMIC_PLANNER_SYSTEM_PROMPT,
)


def _sample_rows():
    return [
        # 1. Mombasa Ward-level row (no entity_level='County' row exists for this indicator)
        {
            "id": "uuid-1",
            "indicator_id": "KE_MOMBASA_SKILLED_BIRTH",
            "spi": "KEDIS-SPI-001-SB",
            "name": "Proportion of births attended by skilled health personnel",
            "pillar": "Social",
            "sector": "Health",
            "sub_sector": "Maternal Health",
            "year": 2023,
            "value": 84.5,
            "unit": "Per cent",
            "source_mcda": "Mombasa County APR",
            "is_verified": True,
            "is_hidden": False,
            "entity_level": "Ward",
            "county_code": "001",
            "county_name": "Mombasa",
            "subcounty_name": "Mvita",
            "ward_name": "Tononoka",
            "embedding": [0.9, 0.1, 0.0],
            "2021": 78.0,
            "2022": 81.2,
            "2024": 86.0,
            "2025": 90.0,
            "2027": 95.0,
        },
        # 2. Mombasa Sub-County row for the same indicator
        {
            "id": "uuid-2",
            "indicator_id": "KE_MOMBASA_SKILLED_BIRTH",
            "spi": "KEDIS-SPI-001-SC",
            "name": "Proportion of births attended by skilled health personnel",
            "pillar": "Social",
            "sector": "Health",
            "sub_sector": "Maternal Health",
            "year": 2023,
            "value": 79.0,
            "unit": "Per cent",
            "source_mcda": "Mombasa County APR",
            "is_verified": True,
            "is_hidden": False,
            "entity_level": "Sub-County",
            "county_code": "001",
            "county_name": "Mombasa",
            "subcounty_name": "Likoni",
            "ward_name": None,
            "embedding": [0.88, 0.12, 0.0],
            "2024": 81.5,
        },
        # 3. Kisumu County-level row
        {
            "id": "uuid-3",
            "indicator_id": "KE_KISUMU_SKILLED_BIRTH",
            "spi": "KEDIS-SPI-042-SB",
            "name": "Proportion of births attended by skilled health personnel",
            "pillar": "Social",
            "sector": "Health",
            "sub_sector": "Maternal Health",
            "year": 2024,
            "value": 88.0,
            "unit": "Per cent",
            "source_mcda": "Kisumu County APR",
            "is_verified": True,
            "is_hidden": False,
            "entity_level": "County",
            "county_code": "042",
            "county_name": "Kisumu",
            "embedding": [0.89, 0.11, 0.0],
        },
        # 4. Nakuru County-level row
        {
            "id": "uuid-4",
            "indicator_id": "KE_NAKURU_SKILLED_BIRTH",
            "spi": "KEDIS-SPI-032-SB",
            "name": "Proportion of births attended by skilled health personnel",
            "pillar": "Social",
            "sector": "Health",
            "sub_sector": "Maternal Health",
            "year": 2024,
            "value": 76.0,
            "unit": "Per cent",
            "source_mcda": "Nakuru County APR",
            "is_verified": True,
            "is_hidden": False,
            "entity_level": "County",
            "county_code": "032",
            "county_name": "Nakuru",
            "embedding": [0.87, 0.13, 0.0],
        },
        # 5. National GDP Growth (wide + long)
        {
            "id": "uuid-5",
            "indicator_id": "KE_NAT_GDP_GROWTH",
            "spi": "KEDIS-SPI-NAT-GDP",
            "name": "Real GDP Growth Rate",
            "pillar": "Economic",
            "sector": "Macroeconomic",
            "year": 2024,
            "value": 5.0,
            "unit": "Per cent",
            "source_mcda": "KNBS Economic Survey",
            "is_verified": True,
            "is_hidden": False,
            "entity_level": "National",
            "embedding": [0.1, 0.9, 0.0],
            "2020": 1.0,
            "2021": 2.0,
            "2022": 3.0,
            "2023": 4.0,
            "2025": 5.5,
        },
        # 6. National Inflation Rate (for bivariate OLS with GDP Growth)
        {
            "id": "uuid-6",
            "indicator_id": "KE_NAT_CPI_INFLATION",
            "spi": "KEDIS-SPI-NAT-CPI",
            "name": "Annual Headline CPI Inflation Rate",
            "pillar": "Economic",
            "sector": "Macroeconomic",
            "year": 2024,
            "value": 10.0,
            "unit": "Per cent",
            "source_mcda": "KNBS",
            "is_verified": True,
            "is_hidden": False,
            "entity_level": "National",
            "embedding": [0.15, 0.85, 0.0],
            "2020": 2.0,
            "2021": 4.0,
            "2022": 6.0,
            "2023": 8.0,
        },
        # 7. Hidden row that must NEVER be returned
        {
            "id": "uuid-7",
            "indicator_id": "KE_MOMBASA_HIDDEN",
            "spi": "KEDIS-SPI-HIDDEN",
            "name": "Proportion of births attended by skilled health personnel",
            "year": 2024,
            "value": 99.9,
            "unit": "Per cent",
            "source_mcda": "Draft",
            "is_verified": False,
            "is_hidden": True,
            "entity_level": "County",
            "county_code": "001",
            "county_name": "Mombasa",
        },
    ]


class TestAnalyticsRAG(unittest.TestCase):
    def setUp(self):
        self.rows = _sample_rows()
        self.retriever = ScopedIndicatorRetriever(
            rows=self.rows,
            embedder=lambda q: [0.9, 0.1, 0.0] if "birth" in q.lower() else [0.1, 0.9, 0.0],
        )

    def test_prompts_contain_required_directives(self):
        self.assertIn("dataset_scope", EPISTEMIC_PLANNER_SYSTEM_PROMPT)
        self.assertIn("strict_entity_level", EPISTEMIC_PLANNER_SYSTEM_PROMPT)
        self.assertIn("projection_or_target", ALPHAECONOMIST_SYSTEM_PROMPT)
        self.assertIn("[SPI:", ALPHAECONOMIST_SYSTEM_PROMPT)

    def test_multi_tier_county_retrieval_without_forcing_county_level(self):
        res = self.retriever.retrieve(
            metric_query="skilled birth attendance",
            dataset_scope="county",
            county_name="Mombasa",
            strict_entity_level=None,
        )
        self.assertFalse(res["abstained"])
        self.assertEqual(res["matched_rows"], 2)
        levels = {ind["entity_level"] for ind in res["indicators"]}
        self.assertEqual(levels, {"Ward", "Sub-County"})
        # Hidden row must be excluded
        self.assertTrue(all(ind["indicator_id"] != "KE_MOMBASA_HIDDEN" for ind in res["indicators"]))

        # When strict_entity_level="County" is explicitly requested for Mombasa, 0 rows match -> abstain
        strict_res = self.retriever.retrieve(
            metric_query="skilled birth attendance",
            dataset_scope="county",
            county_name="Mombasa",
            strict_entity_level="County",
        )
        self.assertTrue(strict_res["abstained"])
        self.assertEqual(strict_res["matched_rows"], 0)

    def test_national_vs_county_dataset_isolation(self):
        nat_res = self.retriever.retrieve(
            metric_query="skilled births",
            dataset_scope="national",
        )
        # All skilled birth rows are sub-national, so national scope MUST NOT return county/ward rows
        self.assertTrue(nat_res["abstained"])
        self.assertEqual(nat_res["matched_rows"], 0)

        county_gdp = self.retriever.retrieve(
            metric_query="Real GDP growth",
            dataset_scope="county",
        )
        # GDP growth is National only, so county scope MUST NOT leak National rows
        self.assertTrue(county_gdp["abstained"])
        self.assertEqual(county_gdp["matched_rows"], 0)

    def test_long_and_wide_series_normalization_and_projection_separation(self):
        mombasa_ward = self.rows[0]
        pts = normalize_indicator_series(mombasa_ward)
        years = [p["year"] for p in pts]
        self.assertEqual(years, [2021, 2022, 2023, 2024, 2025, 2027])
        actuals = [p for p in pts if p["series_type"] == "actual"]
        projections = [p for p in pts if p["series_type"] == "projection_or_target"]
        self.assertEqual([p["year"] for p in actuals], [2021, 2022, 2023, 2024])
        self.assertEqual([p["year"] for p in projections], [2025, 2027])

        res = self.retriever.retrieve(
            metric_query="Real GDP growth",
            dataset_scope="national",
        )
        desc = compute_descriptive_stats(res["indicators"])
        gdp = desc["indicators"][0]
        # Historical actuals are 2020..2024 -> values [1, 2, 3, 4, 5], mean = 3.0, NOT polluted by 2025 target 5.5
        self.assertEqual(gdp["latest_year"], 2024)
        self.assertEqual(gdp["latest_value"], 5.0)
        self.assertEqual(gdp["mean"], 3.0)
        self.assertEqual(gdp["median"], 3.0)
        self.assertEqual(gdp["yoy_change"], 1.0)
        self.assertEqual(gdp["projection_summary"]["n_obs"], 1)
        self.assertEqual(gdp["projection_summary"]["latest_year"], 2025)
        self.assertEqual(gdp["projection_summary"]["latest_value"], 5.5)

    def test_deterministic_spatial_and_econometric_ols(self):
        # Spatial comparison across all counties for skilled births
        spatial_res = self.retriever.retrieve(
            metric_query="skilled birth",
            dataset_scope="county",
        )
        spatial = compute_spatial_analysis(spatial_res["indicators"], national_benchmark=80.0)
        self.assertEqual(spatial["unit_count"], 4)
        self.assertEqual(spatial["rankings"][0]["rank"], 1)
        self.assertEqual(spatial["rankings"][0]["unit_name"], "Kisumu")
        self.assertEqual(spatial["rankings"][0]["diff_from_national"], 8.0)
        self.assertEqual(spatial["spread_max_minus_min"], 12.0)  # 88.0 - 76.0
        self.assertGreater(spatial["iqr"], 0.0)
        self.assertAlmostEqual(spatial["top_to_bottom_ratio"], round(88.0 / 76.0, 4))

        # Econometric bivariate OLS: National GDP (1,2,3,4,5) vs CPI (2,4,6,8,10) -> exact y = 0 + 2x
        macro_res = self.retriever.retrieve(
            metric_query="",
            dataset_scope="national",
        )
        econ = compute_econometric_analysis(macro_res["indicators"])
        self.assertEqual(econ["status"], "ok")
        self.assertEqual(econ["mode"], "bivariate_ols")
        self.assertEqual(econ["n"], 5)
        self.assertAlmostEqual(econ["intercept_beta0"], 0.0, places=4)
        self.assertAlmostEqual(econ["slope_beta1"], 2.0, places=4)
        self.assertAlmostEqual(econ["r_squared"], 1.0, places=4)
        self.assertAlmostEqual(econ["pearson_r"], 1.0, places=4)
        self.assertIn("does NOT establish causal", econ["caveat"])

        # Single-indicator time-trend OLS
        gdp_only = self.retriever.retrieve(
            metric_query="Real GDP growth",
            dataset_scope="national",
            indicator_id="KE_NAT_GDP_GROWTH",
        )
        self.assertEqual(gdp_only["matched_rows"], 1)
        trend_econ = compute_econometric_analysis(gdp_only["indicators"])
        self.assertEqual(trend_econ["mode"], "time_trend_ols")
        self.assertAlmostEqual(trend_econ["slope_beta1"], 1.0, places=4)
        self.assertAlmostEqual(trend_econ["r_squared"], 1.0, places=4)

    def test_orchestrator_abstention_and_grounded_synthesis(self):
        synth_calls = []

        def fake_synthesizer(sys_prompt, user_ctx):
            synth_calls.append(user_ctx)
            return "Grounded answer with [SPI: KEDIS-SPI-NAT-GDP | indicator_id: KE_NAT_GDP_GROWTH | National]."

        orchestrator = AlphaEconomistRAGOrchestrator(
            retriever=self.retriever,
            llm_synthesizer=fake_synthesizer,
        )

        # 1. Missing indicator -> hard abstention, synthesizer MUST NOT be called
        abstain_out = orchestrator.answer("What is the geothermal megawatt output in Turkana?")
        self.assertTrue(abstain_out["abstained"])
        self.assertEqual(abstain_out["matched_rows"], 0)
        self.assertEqual(abstain_out["citations"], [])
        self.assertEqual(len(synth_calls), 0)

        # 2. Valid Mombasa query (resolves Ward/Sub-County without forcing County tier)
        mombasa_out = orchestrator.answer("Analyze skilled birth attendance in Mombasa")
        self.assertFalse(mombasa_out["abstained"])
        self.assertEqual(mombasa_out["plan"]["dataset_scope"], "county")
        self.assertIsNone(mombasa_out["plan"]["strict_entity_level"])
        self.assertEqual(mombasa_out["matched_rows"], 2)
        self.assertEqual(len(synth_calls), 1)
        self.assertIn("[SPI: KEDIS-SPI-001-SB", mombasa_out["citations"][0])


if __name__ == "__main__":
    unittest.main()
