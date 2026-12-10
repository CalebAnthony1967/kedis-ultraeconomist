# KEDIS Alpha Economist Agent: Multi-Step Analytical Reasoning, Econometric & Causal Inference, Nowcasting, Scenario Simulation & Narrative Synthesis Plan

Upgrades **KEDIS Alpha Economist Agent** from stopping at a static indicator lookup summary/table to executing composable deterministic analytics (trend diagnostics, cross-indicator econometric & causal/lag inference, damped-trend nowcasting, and shock scenario simulations) paired with **LLM-powered narrative synthesis**, KIPPRA repository economic mechanisms, Critic Gate numeric-whitelist parity, and an additive PostgreSQL migration (`014`) for longitudinal sector-panel discovery.

## User Review & Critical Decisions

> [!IMPORTANT]
> **Database Update Assessment & Migration (`014`):** Existing KEDIS tables already store full multi-year panels (`series_json`) and KIPPRA literature (`kippra_repo_chunks`), so **no destructive schema changes** to existing tables are required. However, an **additive, idempotent SQL migration (`014`)** is included in this plan to add an analytical longitudinal panel & MTEF-crosswalk RPC (`search_sector_analytical_panel`) so broad sector insight, causal, and nowcast queries retrieve multi-year overlapping series rather than single-year snapshots. No source or SQL files have been modified yet—approve this plan to proceed with implementation and generate the migration script.

- **Zero Hardcoded Terms or Keyword Hacks:** Analytical depth and reasoning modes are classified dynamically by the LLM semantic planner from user intent and conversation context—never by hardcoding test phrases such as `"insights"`, `"causes"`, or `"nowcast"`.
- **Root-Cause Fix for Why Rich Narratives Disappeared:** Three coupled bottlenecks currently cause insight queries like *"Give me insights about ICT sector"* to look like bare lookup tables:
  1. Broad domain/insight queries were treated as single-shot `point_value` lookups capped at 3 indicators and simple `YoY/CAGR` math.
  2. Analytical outputs beyond single-equation OLS (multi-indicator patterns, elasticities, nowcasts, and scenarios) were not computed deterministically or registered in the Critic Gate numeric whitelist—causing the post-generation numeric auditor to discard LLM narratives whenever derived insights appeared and fall back to a static lookup table.
  3. The synthesis instructions and deterministic fallback formatter defaulted to compact Q&A tables instead of structured analytical storytelling.
- **Confirmed Analytical Defaults (Customizable per Prompt):**
  - When a user requests scenario simulation without specifying shock sizes, compute a **Baseline (historical trend)** alongside standardized **±10% and ±20% (or ±1 SD) sensitivity bands** bounded safely for rates/percentages (`0–100%`).
  - When the latest verified KEDIS observation predates the current calendar year, **Nowcasting** extrapolates deterministically using damped trend/CAGR with RMSE confidence bands and explicitly tags every extrapolated value as `Model Nowcast` (never as a verified historical actual).

---

## 1. Overview & Core Concept

- **What It Does:** Dynamically interprets whether a user needs a simple lookup or multi-step economic intelligence—spanning **Descriptive & Trend Pattern Analysis**, **Econometric & Causal Driver Inference** (*what drives what*), **Nowcasting** (*where indicators likely stand today*), **Scenario Simulation** (*what could happen under policy shocks*), and **Grounded Narrative Synthesis** uniting KEDIS numbers with KIPPRA policy literature.
- **Target Audience / Persona:** KIPPRA researchers, national and county policy planners, and sector economists seeking actionable economic insights rather than raw indicator dumps.
- **Key Value:** Transforms broad exploratory questions (*"Give me insights about the ICT sector"*, *"What drives youth unemployment?"*, *"Nowcast maternal health coverage to this year"*, *"Simulate a 20% boost in agricultural extension"*) into transparent, rigorously cited economic briefs backed by verified math and KIPPRA institutional literature.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **Exploratory Sector & Thematic Insights Flow (e.g., *"Give me insights about ICT sector"*):**
   - The LLM semantic planner recognizes a broad analytical insight request, extracts clean domain concepts (`["ict"]`) and canonical MTEF sector (`"Energy, Infrastructure & ICT"`), sets analytical depth to multi-step synthesis, and activates KIPPRA Repository retrieval alongside KEDIS DB discovery.
   - Progressive retrieval fetches multi-year sector indicators (prioritizing longitudinal depth) and relevant KIPPRA papers.
   - The deterministic math suite automatically computes series trajectories, inflection/acceleration shifts, cross-indicator co-movement/correlations, lag-lead driver checks, and (where historical data ends before the current year) a model nowcast.
   - The synthesizer renders a structured **Executive Synthesis** opening with high-level sector takeaways, followed by **Trends & Structural Patterns**, **Cross-Indicator Drivers & KIPPRA Mechanisms**, **Current-Year Nowcast / Outlook**, and a **Compact Verified Evidence Reference** + inline chart.
2. **Causal & Econometric Inference Flow (*"What causes/drives X?"*):**
   - Planner selects target outcome and candidate explanatory indicators in the same sector/scope.
   - Math engine pairs overlapping years or counties, runs bivariate/driver OLS regressions (`slope β₁`, `SE`, `t-stat`, `R²`, `Pearson r`, elasticity `%ΔY/%ΔX`, and 1-year lag checks `X_{t-1} → Y_t`), and attaches mandatory econometric caveats (sample size `N`, statistical association vs. structural causality, small-`n` warning).
   - LLM narrator combines those exact parameters with KIPPRA repository explanations of economic transmission channels.
3. **Nowcasting & What-If Scenario Simulation Flow:**
   - **Nowcasting:** Identifies when verified actuals end prior to the current year (`latestActualYear < currentYear`), computes a damped-trend / OLS projection to the current year with `±1 RMSE` bounds, and renders actuals vs. nowcast transparently in both text and chart.
   - **Scenario Simulation:** Applies user-specified shocks (or standardized ±10%/±20% policy shock bands when unspecified) over a 3–5 year horizon using verified elasticities or trend baselines, outputting a clean comparison table (`Baseline` vs. `Upside Shock` vs. `Downside Drag`) and multi-line trajectory chart.
4. **Offline / Fallback Narrative Parity:**
   - Even when the external LLM service is unavailable or rate-limited, the deterministic fallback formatter assembles structured narrative paragraphs covering computed trends, correlations, nowcasts, scenarios, and KIPPRA literature summaries—never reverting to a bare indicator list.

### Visual Identity & Theme

- **Aesthetic Direction:** Preserves KIPPRA's institutional editorial clarity—clean executive headings, concise takeaway callouts, tabular numerals (`font-variant-numeric: tabular-nums`) in comparative evidence and scenario tables, and zero `"Sovereign"` labels anywhere in the interface.
- **Epistemic Transparency Badges & Visual Separation:**
  - Verified historical KEDIS records carry `[SPI: ... | indicator_id: ...]` provenance badges.
  - KIPPRA repository mechanisms carry `[KIPPRA-PPR: Title (Year)]` citations.
  - Derived model outputs are visually and verbally separated with explicit **`Model Nowcast`** and **`Scenario Simulation`** tags plus sample-size/RMSE methodology notes so decision-makers never mistake projections for official KNBS/CBK actuals.

### Interactive Feedback & Motion

- **Live Analytical Progress Trace:** Streams transparent stage updates (*Semantic Planning → Longitudinal Panel & Crosswalk Discovery → Trend, Causal & Nowcast Math → Critic Numeric Audit → Executive Synthesis*).
- **Dynamic Follow-Up Chips:** Suggests next natural analytical steps grounded in retrieved data (e.g., drilling into causal drivers, running a county breakdown, simulating an upside shock, or generating a two-pane Policy Brief).

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Dynamic LLM-First Analytical Classification (Zero Keyword Hardcoding):**
  - *Chosen Approach:* Extend the structured semantic planner schema with explicit `analytical_depth` (`lookup`, `insights`, `econometric_causal`, `nowcast`, `scenario_simulation`) and `analytical_goals[]`, allowing the LLM to infer analytical depth and required mathematical modules from context across any phrasing, while keeping a clean offline heuristic fallback.
  - *Why:* Hardcoding trigger words (`"insights"`, `"simulate"`, `"causes"`) breaks on paraphrases and violates the semantic architecture.
  - *Alternatives Considered:* Expanding regex rules in deterministic planning; rejected as brittle and unsustainable.

- **Decision 2 — Composable Deterministic Math Suite + Critic Gate Whitelist Parity:**
  - *Chosen Approach:* Keep **100% of quantitative math inside deterministic JavaScript routines** (trend breaks, acceleration/deceleration, cross-indicator Pearson/OLS elasticity & lag checks, damped-trend nowcasts with RMSE, and bounded scenario shocks), and register every single computed figure in the Critic Gate numeric whitelist before auditing the LLM narrative. Increase synthesis token budget (`~2200` tokens for multi-step analysis) and restructure synthesis prompts by `analytical_depth`.
  - *Why:* Without whitelisting computed trend deltas, elasticities, nowcasts, and scenario bands, the Critic Gate treats genuine analytical numbers as "unverified" and strips out the LLM narrative in favor of a bare table. Keeping arithmetic deterministic guarantees zero LLM math hallucinations.
  - *Alternatives Considered:* Allowing the LLM to compute numbers freehand and loosening numeric checks; rejected because it risks fabricated statistics.

- **Decision 3 — Non-Destructive Database Enhancement (`Migration 014`) vs. Application-Only Retrieval:**
  - *Chosen Approach:* Keep all existing indicator and KIPPRA repository table schemas intact (no table alterations needed), and add **Migration `014`** introducing an additive, idempotent SQL RPC (`search_sector_analytical_panel`) with column-guarded `mtef_sector_crosswalk` indexes. This RPC expands sector/concept queries across crosswalk aliases, prioritizes indicators with strong multi-year depth (`observation_count >= 3`), and balances indicator diversity across a sector so econometric/causal/nowcast routines always receive analyzable panels.
  - *Why:* Existing progressive search works well for finding matching indicators, but single-year rows can outrank longitudinal series on broad insight prompts, and crosswalk aliases were not expanded directly inside SQL. An additive RPC preserves 100% backward compatibility with all existing callers.
  - *Alternatives Considered:* Fetching up to hundreds of full rows into memory for client-side filtering; rejected due to payload size and slower latency.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ 1. LLM-FIRST SEMANTIC & ANALYTICAL PLANNER                                 │
│  • Infers Intent, Clean Subject Concepts, Geography & Time Scope           │
│  • Assigns `analytical_depth` & `analytical_goals[]` dynamically           │
│    (insights | trend_patterns | causal_econometric | nowcast | scenario)   │
│  • Enables KIPPRA Repository Co-Retrieval (`HYBRID_SYNTHESIS`) automatically│
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │ Structured Plan + Goals
                                      ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ 2. PROGRESSIVE + LONGITUDINAL PANEL RETRIEVAL (DB + KIPPRA Repo Only)      │
│  • Broad/Insight & Causal Mode: queries `search_sector_analytical_panel`   │
│    (Migration 014) + `search_indicators_progressive` (Migration 013)       │
│  • Expands `mtef_sector_crosswalk`, prioritizes multi-year series (N >= 3) │
│  • Co-retrieves KIPPRA policy chunks for economic & institutional context  │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │ Verified Multi-Series Observations
                                      ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ 3. COMPOSABLE DETERMINISTIC ANALYTICAL ENGINE (Pure Math, Zero Guessing)   │
│  ┌─────────────────────┬──────────────────────┬──────────────────────────┐ │
│  │ Trend & Pattern     │ Econometric & Causal │ Nowcast & Scenario Sim   │ │
│  │ • Inflection years  │ • Cross-series r     │ • Damped-trend nowcast   │ │
│  │ • Phase acceleration│ • Bivariate OLS/Elas.│   to current year ± RMSE │ │
│  │ • Volatility/regime │ • 1-yr lag-lead check│ • Baseline vs ±10/20% or │ │
│  │ • Multi-series rank │ • Strict N/R² caveats│   custom shock paths     │ │
│  └─────────────────────┴──────────────────────┴──────────────────────────┘ │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │ Analytics Bundle + Chart Spec
                                      ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ 4. CRITIC GATE PARITY & EXECUTIVE NARRATIVE SYNTHESIZER                    │
│  • Whitelists ALL verified rows + ALL deterministic math/scenario outputs  │
│  • Adaptive Prompting: Structured Economic Insights / Causal / Forecast    │
│  • Deterministic Narrative Fallback: Structured narrative + tables + charts │
│  • Strict Epistemic Tags: Actual vs. Model Nowcast vs. Scenario Simulation │
└────────────────────────────────────────────────────────────────────────────┘
```

### Data Model & SQL Migration Strategy (`014`)

Existing core tables (`national_indicators`, `county_indicators`, `metric_catalog`, `mtef_sector_crosswalk`, `kippra_repo_documents`, `kippra_repo_chunks`, `agent_runs`) remain **completely unaltered**; analytics telemetry fits naturally into the existing `JSONB` payloads. When approved, an additive, idempotent **Migration `014`** will be generated containing:

1. **Column-Guarded MTEF Crosswalk & Sector Indexes:** Safely checks `information_schema.columns` before adding GIN trigram/B-tree indexes on `mtef_sub_sector`, `english_aliases` (or `aliases` if present), and `(canonical_sector, is_hidden)` composite filters so sector-wide lookups stay fast.
2. **Additive `search_sector_analytical_panel` PostgreSQL RPC:**
   - Accepts `p_concepts TEXT[]`, `p_sector TEXT`, `p_query_embedding public.vector`, `p_dataset_scope TEXT`, `p_county TEXT`, `p_strict_entity_level TEXT`, `p_year_from INT`, `p_year_to INT`, `p_prefer_longitudinal BOOLEAN DEFAULT TRUE`, and `p_limit INT DEFAULT 160`.
   - Expands `p_sector` and `p_concepts` through `mtef_sector_crosswalk` dynamically in SQL.
   - Scores candidates using semantic/lexical relevance **plus** longitudinal depth weighting (`observation_count >= 3`) when `p_prefer_longitudinal = TRUE`, while enforcing strict National vs. Sub-National tier isolation and zero changes to existing `search_indicators_scoped` or `search_indicators_progressive` signatures.

### Interactive Component & State Mapping

- **Semantic Planner State:** Stores `analyticalDepth` (`lookup`, `insights`, `econometric_causal`, `nowcast`, `scenario_simulation`), `analyticalGoals[]`, `scenarioParams` (shock variable, `%` or unit delta, horizon years), and expanded `allowedComputations` (`trend_diagnostics`, `cross_series_correlation`, `causal_drivers`, `nowcasting`, `scenario_simulation`) without touching or overwriting active policy-brief or clarification resume state.
- **Math & Chart State:** Attaches structured `trendDiagnostics`, `crossSeriesCorrelations`, `causalDrivers`, `nowcasts`, and `scenarios` onto the analytics payload and upgrades `buildChartSpec` to emit multi-line historical+nowcast/scenario charts cleanly for insight and forecast queries.
- **Critic Audit & Synthesizer State:** Registers every derived scalar (growth shifts, correlation `r`, OLS `β₁`/`R²`/elasticities, nowcast point & lower/upper bounds, scenario horizon projections) in the numeric audit whitelist before validating LLM prose, ensuring rich narratives pass verification cleanly while genuinely fabricated figures are still caught and corrected.

### Key Verification Scenarios

1. **Broad Sector Insight Prompt (*"Give me insights about ICT sector"*):** Verifies dynamic classification without hardcoded terms, longitudinal multi-indicator + KIPPRA repo retrieval, execution of trend/correlation/nowcast diagnostics, Critic Gate pass without fallback table replacement, and rich narrative output with `[SPI]` + `[KIPPRA-PPR]` citations.
2. **Econometric & Causal Inference Prompt (*"What drives youth unemployment across counties?"* / *"How does ICT literacy relate to digital adoption?"*):** Verifies cross-indicator pairing, OLS/elasticity & lag-lead statistics with small-`N` / non-causality caveats, and mechanism synthesis grounded in KIPPRA literature.
3. **Nowcasting Prompt (*"Where is broadband / ICT penetration likely right now?"*):** Verifies damped-trend extrapolation from `latestActualYear` to the current year with RMSE bounds and explicit `Model Nowcast` labeling distinct from historical actuals.
4. **Scenario Simulation Prompt (*"What could happen if ICT training increases by 20% over the next 3 years?"*):** Verifies baseline vs. upside/downside shock trajectories bounded to valid indicator units and rendered as structured tables + multi-series chart specs.
5. **Regression & Build Gate:** Automated regression tests covering all four analytical modes, Critic Gate numeric whitelist parity, offline narrative fallback parity, clean linting, and production build.
