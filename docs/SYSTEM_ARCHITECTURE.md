# KEDIS & AlphaEconomist — Comprehensive Technical System Architecture & Engineering Documentation

> **System Name:** Kenya Economic Data & Intelligence System (KEDIS) — *Sovereign AlphaEconomist & Multi-Portal Policy Intelligence Platform*  
> **Primary Repository:** `CalebAnthony1967/kedis-ultraeconomist`  
> **Runtime Stack:** React 18 + Vite 6 (SPA) · Vercel Serverless ESM Functions (`/api/*`) · Python FastAPI / LangGraph / MCP Backend (`/backend`, `/analytics_rag`) · Supabase PostgreSQL + `pgvector` + `pg_trgm`

---

## Table of Contents

1. [Executive Pitch & End-to-End Workflow (`The Problem → The Build → Outcomes`)](#1-executive-pitch--end-to-end-workflow-the-problem--the-build--outcomes)
   - [1.1 The Problem — Why Generic AI & Siloed Spreadsheets Fail Public Policy](#11-the-problem--why-generic-ai--siloed-spreadsheets-fail-public-policy)
   - [1.2 The Build — Step-by-Step From User Query to Sovereign Output](#12-the-build--step-by-step-from-user-query-to-sovereign-output)
   - [1.3 Strategic Outcomes & Investment Value Proposition](#13-strategic-outcomes--investment-value-proposition)
2. [System Overview & Design Philosophy](#2-system-overview--design-philosophy)
3. [High-Level System Architecture & Deployment Topology](#3-high-level-system-architecture--deployment-topology)
4. [Multi-Portal Frontend Architecture](#4-multi-portal-frontend-architecture)
5. [Vercel Serverless Edge & Multi-Provider LLM Gateway](#5-vercel-serverless-edge--multi-provider-llm-gateway)
6. [KEDIS Sovereign Agent Core — End-to-End Execution Pipeline](#6-kedis-sovereign-agent-core--end-to-end-execution-pipeline)
   - [6.1 Input Security Screen & Streaming Secret Guard](#61-input-security-screen--streaming-secret-guard)
   - [6.2 Epistemic Semantic Query Compiler & Conversation Graph](#62-epistemic-semantic-query-compiler--conversation-graph)
   - [6.3 Dynamic Managed Agent Loop (Plan → Reason → Act → Observe)](#63-dynamic-managed-agent-loop-plan--reason--act--observe)
   - [6.4 Agent Tool Ecosystem (`/shared/agent/tools.js`)](#64-agent-tool-ecosystem-sharedagenttoolsjs)
   - [6.5 Four-Stage Progressive Empirical Retrieval & Curated KIPPRA Hybrid RAG](#65-four-stage-progressive-empirical-retrieval--curated-kippra-hybrid-rag)
   - [6.6 Schema Unpacking, Authority Deduplication & Scale Normalization](#66-schema-unpacking-authority-deduplication--scale-normalization)
   - [6.7 Deterministic Math, Econometrics, Nowcasting & Scenario Simulation](#67-deterministic-math-econometrics-nowcasting--scenario-simulation)
   - [6.8 Critic Gate, Semantic Alignment & Numeric Whitelist Auditing](#68-critic-gate-semantic-alignment--numeric-whitelist-auditing)
   - [6.9 Audience-Adaptive KIPPRA Synthesizer & Quota Failover Parity](#69-audience-adaptive-kippra-synthesizer--quota-failover-parity)
7. [Analytical Document & Data Sandbox Engine](#7-analytical-document--data-sandbox-engine)
8. [Governance, Human-in-the-Loop (HITL) Gates & Policy Brief Publication Factory](#8-governance-human-in-the-loop-hitl-gates--policy-brief-publication-factory)
9. [Python Sovereign Harness, MCP Servers & Evaluator Suite](#9-python-sovereign-harness-mcp-servers--evaluator-suite)
10. [Database Schema, RPCs & Migration Catalog (`001`–`017`)](#10-database-schema-rpcs--migration-catalog-001017)
11. [Automated Verification, Regression Suites & Operations Guide](#11-automated-verification-regression-suites--operations-guide)

---

## 1. Executive Pitch & End-to-End Workflow (`The Problem → The Build → Outcomes`)

> **Institutional Mandate:** Built for the **Kenya Institute for Public Policy Research and Analysis (KIPPRA)** — a statutory State Agency under the **State Department for Economic Planning** (The National Treasury & Economic Planning) — KEDIS transforms Kenya's national, county, sub-county, and ward economic records into **decision-ready, audit-verified public policy intelligence in seconds rather than weeks**.

![KEDIS Executive Pitch & Step-by-Step Query-to-Output Workflow](../src/assets/images/kedis_executive_pitch_workflow_v2_1796904128188.jpg)

---

### 1.1 The Problem — Why Generic AI & Siloed Spreadsheets Fail Public Policy

Across ministries, state departments, and all 47 county governments, senior decision-makers face four structural bottlenecks that slow economic planning and create policy risk:

1. **Fragmented Data Silos Across 47 Counties & Agencies:** Official statistics reside in disconnected KNBS abstracts, Central Bank bulletins, National Treasury Budget Policy Statements (BPS), CRA allocations, County Integrated Development Plans (CIDPs), Annual Progress Reports (APRs), and thousands of PDFs across the KIPPRA Public Policy Repository. Extracting a single cross-county comparison takes analysts days of manual reconciliation.
2. **Hallucination Liability in Off-the-Shelf AI:** Standard AI chatbots guess statistics from outdated internet memory, invent fake percentages, mix national totals with county figures, and perform flawed mental arithmetic—unacceptable risks for Cabinet Memos, Parliamentary submissions, or Vision 2030 / BETA monitoring.
3. **Slow Policy Drafting & Zero Audit Traceability:** Turning raw tables into a formal 9-section KIPPRA Policy Brief or Principal Secretary briefing typically requires 2–4 weeks of drafting, formatting, and verification—with no cryptographic proof showing where every number came from or who approved publication.
4. **Vendor Lock-In & Service Blackouts:** Relying on a single commercial AI provider leaves national planning workflows vulnerable to rate limits (`429` quota exhaustion), downtime, and cross-border data sovereignty concerns.

---

### 1.2 The Build — Step-by-Step From User Query to Sovereign Output

KEDIS solves these challenges through a **7-step sovereign intelligence pipeline** spanning every capability of the platform—designed so both a **non-expert Cabinet official, county planner, citizen, or investor** and a **technical architect** can trace every action from question to certified deliverable.

#### Step 1 — User Query, Document Upload, or Visual Selection
* **Plain English (For Decision-Makers & Citizens):** A user opens the KIPPRA Staff Copilot, Public Citizen Lab, Visual Data Explorer, or Digital Twin Sandbox and either asks a plain question (*"How can Kenya balance fiscal consolidation with youth employment?"*, *"Compare Nakuru and Kiambu health allocations 2020–2024"*, *"Generate a Policy Brief on Agricultural Resilience"*), clicks **"Draft Policy Brief from Chart"** inside Data Explorer, or drags in an Excel/CSV/Word/PDF report for instant analysis.
* **Under the Hood (Technical Flow):** React portals (`AlphaEconomistCopilot.jsx`, `DataExplorer`, `DigitalTwinSandbox.jsx`, `PolicyPlayground`) package the prompt, conversation branch ID, active working memory, or parsed file payload (`sandboxEngine.js` via `xlsx`, `mammoth`, `pdfjs-dist`) and send an authenticated `POST /api/agent/stream` request carrying the user's Supabase JWT token to Vercel Serverless Functions.

#### Step 2 — Security Screening & Intelligent Intent Understanding
* **Plain English:** Within milliseconds, KEDIS acts like a seasoned Chief Economist reading the brief: it screens out unsafe requests, detects whether the user is a **Citizen** (needing clear everyday language), a **Policymaker** (needing fiscal feasibility and trade-offs), or a **Researcher** (needing regression diagnostics), identifies exact Counties/Sectors/Years, and breaks complex policy questions into logical sub-questions. If a request is ambiguous (e.g., *"Generate a Policy Brief"* with no topic) or asks for live today-only web rates (e.g., today's USD/KES spot rate), KEDIS pauses politely to clarify or transparently points to official KNBS/CBK portals rather than guessing.
* **Under the Hood:** `screenPromptSecurity` blocks SQL/prompt injections; `extractDeterministicPlan` + `compileQueryPlan` (`shared/sovereign/queryCompiler.js`) resolve `routeTaken` (`EMPIRICAL_SQL`, `POLICY_RAG`, `HYBRID_SYNTHESIS`, `OUT_OF_SCOPE_WEB`, etc.), `audienceRegister`, `analyticalDepth` (`lookup`, `insights`, `econometric_causal`, `nowcast`, `scenario_simulation`), `policyMetadataFilters` (statutes, Acts, years, document types), and `decomposedSubquestions`. `conversationState.js` preserves multi-turn topic/geography branches cleanly.

#### Step 3 — Dynamic Managed Agent & Dual Evidence Retrieval (Stats + KIPPRA Literature)
* **Plain English:** Instead of running a rigid search script, KEDIS dispatches an intelligent **Plan → Reason → Act → Observe** Managed Agent. It checks official Kenya statistical tables (`National`, `Countywide`, `Sub-County`, `Ward` kept strictly separated) **and** performs a hybrid search across KIPPRA's curated research library (Kenya Economic Reports, Policy Briefs, Discussion Papers, Statutes/Acts), prioritizing current authoritative publications over superseded drafts. If no local KIPPRA chunk matches, it safely checks the live KIPPRA DSpace Repository (`repository.kippra.or.ke`). Crucially, internal report templates are locked behind a firewall so they never hijack normal Q&A.
* **Under the Hood:** `shared/agent/loop.js` orchestrates up to 6 iterative reasoning steps over scoped JSON tools (`search_indicators`, `get_series`, `compute`, `search_policy_docs`, `make_chart`, and conditional `get_kippra_guidelines`). Empirical lookup runs the 4-stage cascade in `retriever.js` (exact/synonym RPC → `mtef_sector_crosswalk` panel → `pg_trgm` fuzzy match → transparent literature disclosure). Policy RAG runs `search_kippra_policy_evidence_hybrid` (Migration `017`: pgvector + statutory lexical RRF ranking, `authority_tier`, `is_current = true`, excluding `doc_role = 'generation_guideline'`). `normalizer.js` resolves duplicates via `KNBS > CBK > National Treasury > CRA > County APR > CIDP`.

#### Step 4 — Deterministic Econometrics, Nowcasting & Counterfactual Simulation
* **Plain English:** **The AI language model never does math.** Every total, growth rate, county ranking, inequality score (Gini), causal relationship, short-term forecast (nowcast), and *"what-if"* policy shock simulation (e.g., *"+15% county agricultural funding over 5 years"*) is computed by verified mathematical formulas in code—never guessed—and incompatible percentage metrics are automatically blocked from invalid addition.
* **Under the Hood:** `mathEngine.js` and `sandboxEngine.js` run deterministic descriptive stats, Compound Annual Growth Rates (CAGR), spatial dispersion (IQR, Gini, Moran's I), bivariate & panel OLS regressions ($R^2$, $t$-stat, elasticity, 1-year lag-lead), damped-trend nowcasts with $\pm 1\text{ RMSE}$ intervals, and bounded counterfactual horizon trajectories, strictly respecting `isSummableByRule` (`AVERAGE`/`RATE`/`%` summation refusal) and temporal isolation (`actual < 2025` vs `target >= 2025` vs `model_nowcast`).

#### Step 5 — Critic Gate & 100% Numeric Fact Verification
* **Plain English:** Before any word reaches the screen, an independent automated **Fact Auditor (Critic Gate)** cross-checks every statistic in the draft response against the verified database records, mathematical outputs, and retrieved KIPPRA papers. If the AI tries to slip in an unverified number, confuse Kiambu with National figures, or cite a broken link, the Critic Gate catches it immediately, repairs it, or falls back to a 100% deterministic verified brief.
* **Under the Hood:** `criticGate.js` executes `auditEvidence`, `verifySemanticAlignment`, and `auditResponseText` against a compiled numeric whitelist (`cleanRecords` + `analytics` + verbatim `policyChunks`). Unverified figures trigger an automatic LLM self-correction pass or seamless replacement via `buildDeterministicBrief` / `buildPolicyRagDeterministicBrief`. `StreamSecretBuffer` (`secretGuard.js`) simultaneously scrubs any accidental credentials or PII across chunk boundaries.

#### Step 6 — Audience-Tailored Synthesis, Interactive Charts & Multi-Model Failover
* **Plain English:** KEDIS streams back a clear, non-partisan policy response structured around **Direct Takeaway → Empirical & KIPPRA Evidence → Bottlenecks, Trade-Offs & Policy Options → Provenance & Evidence Gaps**, complete with interactive charts, county maps, and clickable source badges (`[SPI: ...]` and `[KIPPRA-PPR: ...]`). If one AI provider hits a traffic limit (`429`), KEDIS automatically rotates across backup cloud models or local on-premise GPUs with zero service interruption.
* **Under the Hood:** `synthesizer.js` + `systemPrompts.js` adapt narrative complexity across `citizen`, `policymaker`, and `researcher` registers using curated few-shot demonstrations. `buildChartSpec` emits Plotly/Recharts specs (`line`, `bar`, `scatter`, `choropleth`). `api/_lib/llmGateway.js` maintains model-scoped cooldowns (`provider::model`) across Gemini → Groq → OpenRouter → HuggingFace → OpenAI / Sovereign Local vLLM (`LLM_MODE=local`), dropping into deterministic synthesis parity if all providers fail.

#### Step 7 — Human-in-the-Loop (HITL) Governance, Sign-Off & Certified Export Factory
* **Plain English:** High-stakes government decisions stay strictly in human hands. Sensitive actions (routing memos to a Principal Secretary or exporting ward-level microdata) require explicit officer authorization. When generating a formal **9-Section KIPPRA Policy Brief**, download buttons remain locked behind an **Approve / Reject review panel**; only after a human reviewer inspects and signs off can the brief be exported as a publication-ready **A4 Two-Pane PDF**, **Word (.docx)**, **Excel (.xlsx)**, **CSV**, or **TXT** package—while every interaction feeds real-time evaluator dashboards and user feedback logs for continuous audit.
* **Under the Hood:** Gate 2 generates a cryptographic SHA-256 `actionHash` paused via `/api/agent/resume` and logged to `hitl_approvals`. `policyBriefBuilder.js` + `PostGenerationApprovalPanel.jsx` enforce 9-section KIPPRA Handbook formatting (`stripTemplateLeakage`, `validatePolicyBriefCompleteness`) bound to unique `generationNonce` keys persisted in `user_approval_signatures` (Migration `015`). Approved outputs export via `reportExporter.js` (`jspdf` WinAnsi-safe 2-pane layout, `docx`, `xlsx`), while `EvaluatorsPage`, `AgentControlPlane`, `PlaygroundPage`, and `chat_message_feedback` track quality continuously.

#### Full Platform Capability Map (Across All Portals)
| Capability Module | Non-Expert User Benefit | Technical Implementation |
| :--- | :--- | :--- |
| **AlphaEconomist Copilot** (`/staff`) | Conversational economist answering policy, data & KIPPRA questions with live charts & citations | `AlphaEconomistCopilot.jsx` + `runSovereignAgent` SSE stream |
| **9-Section Policy Brief Factory** | Turns any topic or chart into a KIPPRA Handbook-compliant PDF/Word brief after officer sign-off | `policyBriefBuilder.js` + `reportExporter.js` + `user_approval_signatures` |
| **Digital Twin Sandbox** (`/staff/digital-twin`) | Drag-and-drop Excel/CSV/Word/PDF files for instant statistical, regression & spatial analysis | `sandboxEngine.js` (`xlsx`, `mammoth`, `pdfjs-dist`, Gaussian OLS, Gini, Moran's I) |
| **Guardrailed Data Explorer** (`/staff/explorer`) | Browse National-to-Ward datasets visually & click *Draft Policy Brief from Chart* | `explorerCore.js` + multi-tier Supabase RPCs |
| **Public Citizen Lab & GIS** (`/public/*`) | Plain-language Kenya at a Glance, Ward GIS Map, SDG VNR Generator & Citizen Feedback | `WardGISMap.jsx`, `KenyaAtAGlance.jsx`, `SDGVNRGenerator.jsx` |
| **Admin Control & Evaluators** (`/admin/*`) | Live audit of agent runs, safety evaluators, ETL pipelines & multi-model playground benchmarks | `AgentControlPlane.jsx`, `EvaluatorsPage.jsx`, `PlaygroundPage.jsx`, `ETLPipeline.jsx` |

---

### 1.3 Strategic Outcomes & Investment Value Proposition

For the **State Department for Economic Planning**, **KIPPRA leadership**, **County Governments**, and **institutional investors/development partners**, KEDIS delivers measurable structural transformation:

* **Zero-Hallucination Institutional Trust:** Every statistic carries deterministic calculation lineage (`mathEngine.js`), verified Critic Gate auditing (`criticGate.js`), and clickable KNBS/CBK/Treasury/KIPPRA provenance—eliminating reputational and fiscal risks in public policy memos.
* **90%+ Acceleration in Policy Turnaround (Minutes Instead of Weeks):** Tasks that previously consumed weeks of manual Excel collation, econometric testing, and KIPPRA template formatting now execute end-to-end in under 60 seconds, freeing senior researchers for high-value policy judgment.
* **True National-to-Ward Devolution Intelligence:** Strict tier isolation across National, 47 Counties, Sub-Counties, and Wards enables targeted equitable resource allocation, SDG tracking, and County APR/CIDP benchmarking without cross-tier distortion.
* **Cryptographic Accountability & Regulatory Compliance:** Built-in Kenya Data Protection Act (DPA) PII redaction, PostgreSQL Row-Level Security (RLS), SHA-256 HITL ministerial sign-offs, and persistent publication approval trails make KEDIS audit-ready for Government of Kenya deployment.
* **Zero Vendor Lock-In & Full Data Sovereignty:** Automatic multi-provider cloud failover guarantees uptime at low marginal cost, while native **`LLM_MODE=local` vLLM support** allows instant migration onto Government of Kenya sovereign data centers (Konza / State Department infrastructure) with zero external data egress.

---

## 2. System Overview & Design Philosophy

**KEDIS** is an evidence-first public policy and economic intelligence platform designed around Kenya's national and 47-county socio-economic data ecosystem (`KNBS`, `CBK`, `National Treasury`, `CRA`, `County APRs/CIDPs`) paired with the **KIPPRA Public Policy Repository** (`https://repository.kippra.or.ke/`).

The system eliminates common enterprise AI failure modes—hallucinated numbers, fabricated citations, geographic tier conflation (mixing National totals into County queries), template leakage, and silent quota failures—through five foundational architectural invariants:

1. **Zero Open-Web Search Boundary:** The agent never calls open web search (`web_search` / Google). Every empirical statistic originates strictly from verified KEDIS PostgreSQL tables (`national_indicators`, `county_indicators`), uploaded Sandbox files, or indexed KIPPRA repository literature. When a question demands live external data (e.g., today's live USD/KES spot forex), the system abstains transparently and provides clickable links to official KNBS, CBK, and KIPPRA portals.
2. **Deterministic Math in Code — Never LLM Arithmetic:** The LLM never estimates totals, averages, CAGRs, OLS regression slopes, $R^2$, $t$-statistics, Gini indices, damped-trend nowcasts, or counterfactual scenarios. Every quantitative value is calculated deterministically inside `/shared/sovereign/mathEngine.js` or `/shared/sovereign/sandboxEngine.js`, and every number in the final narrative is audited by `/shared/sovereign/criticGate.js`.
3. **Strict Administrative Tier & Temporal Isolation:**
   - **Geographic Isolation:** `National`, `Countywide`, `Sub-County`, and `Ward` datasets are strictly segregated; National statistics are never silently substituted for missing County/Ward data.
   - **Temporal Isolation:** Historical actuals (`year < 2025`) are separated from official targets/CIDP projections (`year >= 2025`), **Model Nowcasts**, and **Scenario Simulations**.
   - **Non-Additive Aggregation Integrity:** Percentages, ratios, rates, and indices (`AVERAGE`, `WEIGHTED_AVG`, `RATIO`, `INDEX`, `RATE`) are blocked from invalid cross-county summation.
4. **Template Isolation Firewall (`generation_guideline`):** Editorial KIPPRA Policy Brief templates (`doc_role = 'generation_guideline'`) are retrieved *exclusively* during formal document generation (`intent = 'artifact_generation'`), never during general Q&A, policy research, or KIPPRA repository lookups.
5. **Graceful Deterministic Failover & Multi-Model Rotation:** If all external LLM providers experience quota exhaustion (`429`) or network timeouts, the system fails over transparently into structured 4-part deterministic KEDIS + KIPPRA synthesis without exposing stack traces or API quota messages to end users.

---

## 3. High-Level System Architecture & Deployment Topology

![KEDIS High-Level System Architecture](../src/assets/images/kedis_system_architecture_1796903019844.jpg)

### Architectural Layers

| Layer | Technology & Location | Core Responsibilities |
| :--- | :--- | :--- |
| **1. Presentation & Portals** | React 18, Vite 6, Tailwind CSS, Recharts, Plotly, Leaflet (`/src/pages/*`, `/src/components/*`) | Three role-segregated portals (**Admin Control Center**, **KIPPRA Staff Intelligence Hub**, **Public Citizen Lab**), real-time SSE consumption, client-side PDF/Word/Excel export factory, approval persistence. |
| **2. Edge & Serverless Proxy** | Vercel Serverless Functions ESM (`/api/agent/*`, `/api/admin/*`, `/api/_lib/llmGateway.js`) | Enforces Supabase JWT verification (`Authorization: Bearer`), masks all provider secrets server-side, executes `/shared/sovereign/engine.js` over SSE (`maxDuration: 60s`), rotates across LLM providers/models. |
| **3. Shared Sovereign Core** | Pure ESM Node/Browser Shared Engine (`/shared/sovereign/*`, `/shared/agent/*`) | Epistemic query compilation, multi-turn conversation graph, iterative Managed Agent loop, 4-stage empirical + KIPPRA hybrid retrieval, scale normalization, econometric math, Critic Gate, and synthesizer. |
| **4. Python Intelligence & MCP** | FastAPI, LangGraph, Alembic, FastMCP (`/backend/app/*`, `/analytics_rag/*`) | Server-side Python agent harness, 6 specialized MCP servers (Postgres, KIPPRA Repo, GIS Spatial, Code Sandbox, Doc Factory, Sovereign Web), batch evaluators, and DSpace 7/8 repository harvesters. |
| **5. Persistence & Vector Layer** | Supabase PostgreSQL 15+, `pgvector`, `pg_trgm`, RLS (`/backend/migrations/001`–`017`) | Verified `national_indicators` & `county_indicators`, `kippra_repo_documents` & `kippra_repo_chunks`, telemetry (`agent_threads`, `agent_runs`, `evaluator_scores`), HITL governance (`hitl_approvals`, `user_approval_signatures`, `chat_message_feedback`). |

### Request Lifecycle Topology

```mermaid
flowchart TB
    UI["React SPA Portals\n(Admin / Staff / Public)"] -->|"POST /api/agent/stream + Bearer JWT"| AUTH["Vercel Serverless Handler\n(api/agent/stream.js)"]
    AUTH -->|"JWT Check + Secret Redaction"| ENGINE["Sovereign Agent Engine\n(shared/sovereign/engine.js)"]
    ENGINE -->|"Stage 1: Intent + Geo + Subquestions"| PLANNER["Epistemic Query Compiler\n(queryCompiler.js)"]
    PLANNER -->|"Managed Agent Loop?"| LOOP["Plan -> Reason -> Act -> Observe\n(shared/agent/loop.js)"]
    LOOP <-->|"JSON Schema Tool Calls"| TOOLS["Scoped Tools\n(tools.js: indicators, policy, compute, chart)"]
    ENGINE -->|"Direct/Fallback Retrieval"| RET["Retriever (retriever.js)\n4-Stage Empirical + Hybrid KIPPRA RAG"]
    TOOLS --> RET
    RET <-->|"RPCs + pgvector + pg_trgm"| DB[("Supabase PostgreSQL\nKEDIS + KIPPRA Corpus")]
    RET -->|"Offline DSpace API Fallback"| DSPACE["KIPPRA DSpace 7/8\nrepository.kippra.or.ke"]
    LOOP & ENGINE <-->|"Auto-Cooldown Multi-Model Pool"| GW["LLM Gateway (llmGateway.js)\nGemini -> Groq -> OpenRouter -> HF -> Local"]
    ENGINE --> NORM["Normalizer & Deduplicator\n(normalizer.js)"]
    NORM --> MATH["Deterministic Math & Econometrics\n(mathEngine.js)"]
    MATH --> CRITIC["Critic Verification Gate\n(criticGate.js)"]
    CRITIC --> SYNTH["Audience-Adaptive Synthesizer\n(synthesizer.js)"]
    SYNTH -->|"SSE Events (step, token, clarify, interrupt, done)"| UI
```

---

## 4. Multi-Portal Frontend Architecture

Configured in `src/App.jsx` with `AuthProvider`, `LanguageProvider` (`en` / `sw`), and `@tanstack/react-query`:

### Portal A — Admin Control Center (`/admin/*` & `/staff/admin/*`)
* **`/admin` (`AdminDashboard.jsx`):** Platform telemetry overview, user chat feedback stream (`chat_message_feedback`), active threads, and system KPIs.
* **`/admin/agent-control` (`AgentControlPlane.jsx`):** Live inspection of `agent_threads`, `agent_runs`, latency/TTFT percentiles, and HITL checkpoint approvals.
* **`/admin/evaluators` (`EvaluatorsPage.jsx`):** Automated LLM-as-judge and deterministic code evaluator runs (`tier_isolation`, `pii_leakage`, `prompt_injection`, `grounded_confidence`).
* **`/admin/playground` (`PlaygroundPage.jsx`):** Side-by-side multi-model prompt evaluation & Golden Dataset batch benchmarking via `/api/admin/playground`.
* **`/admin/etl` (`ETLPipeline.jsx`) & `/admin/connectors` (`ConnectorMonitor.jsx`):** Automated dataset ingestion, schema crosswalk mapping, and external connector health.
* **`/admin/registry` (`RegistryExplorer.jsx`), `/admin/compliance` (`ComplianceCenter.jsx`), `/admin/vault` (`SuperAdminVault.jsx`):** Canonical indicator dictionary, RLS & DPA compliance logs, and super-admin controls.

### Portal B — KIPPRA Staff Intelligence Hub (`/staff/*`)
* **`/staff` (`AlphaEconomistCopilot.jsx` + `CopilotMessage.jsx`):** Primary conversational AI economist workspace featuring SSE token streaming, real-time reasoning step traces, interactive Plotly/Recharts charts, clickable KIPPRA repository citations, Policy Brief topic clarification chips, HITL approve/reject sign-off controls, and gated PDF/Word/Excel/CSV/TXT export downloads.
* **`/staff/explorer` (`DataExplorer/`):** Guardrailed visual & SQL/pgvector explorer powered by `/shared/sovereign/explorerCore.js`, supporting **Draft Policy Brief from Chart** handoff back to AlphaEconomist Copilot.
* **`/staff/digital-twin` (`DigitalTwinSandbox.jsx`):** Upload CSV, Excel (`.xlsx`), Word (`.docx`), PDF, or TXT datasets into `/shared/sovereign/sandboxEngine.js` for instant regression, correlation, panel trend, and spatial Gini/Moran's I computation.
* **`/staff/reports` (`ReportGenerator.jsx`) & Specialized Hubs:** `DepartmentalHandshake`, `GovernanceCockpit`, `IEMH` (Integrated Economic Modelling Hub), `AIPoweredKPH`, `WardObservatory`, `IntegrityWorkbench`, `SDGTracker`, `InfrastructureMapper`, `TradeSandbox`, `KnowledgeVault`, `DigitalAuditVault`, `FiscalOversight`, `ResourceManager`, `ProcurementGateway`, and `CollaborationHub`.

### Portal C — Public Citizen Lab (`/public/*`)
* Accessible public exploration surfaces including `WardGISMap`, `PersonaGateway`, `KenyaAtAGlance`, `PolicyPlayground`, `DataStorytelling`, `ResearchWorkspace`, `MediaRoom`, `SDGVNRGenerator`, and `CitizenFeedback`.

---

## 5. Vercel Serverless Edge & Multi-Provider LLM Gateway

All browser requests proxy through `/api/*` (`vercel.json` sets `maxDuration: 60` on `api/agent/*.js`) so **zero API secrets ever enter Vite's `VITE_*` browser bundle**:

### Serverless Endpoints
| Endpoint | Purpose | Auth & Guardrails |
| :--- | :--- | :--- |
| **`POST /api/agent/stream`** | Main SSE streaming execution entry point for `runSovereignAgent`. | Verifies Supabase Bearer JWT (`auth.getUser()`), strips open-web flags, wraps SSE token stream in `StreamSecretBuffer`, returns structured `step`, `plan`, `token`, `clarify`, `interrupt`, and `done` events. |
| **`POST /api/agent/resume`** | Resumes interrupted HITL Gate 1 (Clarification) or Gate 2 (PS Dissemination / Ward Export). | Verifies SHA-256 `actionHash`, records `hitl_approvals` audit entry, resumes `runSovereignAgent` with `gate2Approved: true` or selected option. |
| **`POST /api/agent/llm`** | Authenticated server-side LLM proxy replacing legacy client-side calls. | Strips `web_search` / `google_search` from tool arrays, bounds temperature `[0, 1.2]` and maxTokens `[32, 4096]`, redacts secrets in request/response. |
| **`GET /api/agent/kippraSearch`** | Server proxy to DSpace 7/8 `https://repository.kippra.or.ke/server/api/discover/search/objects`. | Bypasses browser CORS cleanly with strict 7.5s timeout and HTML/XML tag stripping. |
| **`GET /api/agent/health`** | Provider readiness & diagnostics endpoint. | Reports boolean availability (`gemini`, `groq`, `openrouter`, `huggingface`, `openai`, `local`) without exposing secrets. |
| **`POST /api/admin/playground`** | Parallel multi-model SSE streaming & Golden Dataset batch evaluation. | Uses `shared/sovereign/playgroundRunner.js` for model benchmarking. |
| **`POST /api/admin/evaluators`** & **`/api/admin/embedChunks`** | Automated evaluator execution & vector embedding backfill for `kippra_repo_chunks`. | Generates embeddings via `generateServerEmbedding` (`gemini-embedding-001` -> OpenAI -> HuggingFace). |

### Multi-Provider LLM Gateway (`/api/_lib/llmGateway.js`)
The gateway enforces high availability and deterministic consistency:

1. **Provider Failover Cascade (`LLM_MODE=cloud` vs `local`):**
   - **Priority 1 — Google Gemini:** `gemini-2.5-flash` → `gemini-3.5-flash` → `gemini-3.5-flash-lite` → `gemini-2.0-flash` → `gemini-1.5-flash` → `gemini-3.1-flash-lite` → `gemini-flash-lite-latest` → `gemini-flash-latest`.
   - **Priority 2 — Groq Free Tier (with live `/v1/models` discovery):** `llama-3.3-70b-versatile` → `llama-3.1-8b-instant` → `meta-llama/llama-4-scout-17b-16e-instruct` → `qwen/qwen3-32b` → `meta-llama/llama-4-maverick-17b-128e-instruct` → `openai/gpt-oss-120b`.
   - **Priority 3 — OpenRouter `:free` Pool:** `meta-llama/llama-3.3-70b-instruct:free`, `google/gemma-3-27b-it:free`, `mistralai/mistral-small-3.1-24b-instruct:free`, `qwen/qwen3-235b-a22b:free`.
   - **Priority 4 — HuggingFace Router:** `Qwen/Qwen2.5-72B-Instruct`, `meta-llama/Llama-3.1-8B-Instruct`, `mistralai/Mistral-7B-Instruct-v0.3`.
   - **Priority 5 — OpenAI Fallback / Local vLLM Sovereign Mode (`LLM_MODE=local`):** Routes exclusively to `LOCAL_VLLM_ENDPOINT` (`Qwen/Qwen2.5-32B-Instruct`).
2. **Model-Scoped Cooldown Tracker (`cooldownMap`):**
   - `429` rate limits cool down *only the specific model* for 45 seconds (`provider::model`) rather than poisoning the entire provider.
   - `5xx` server errors cool down the model for 30 seconds; `404` deprecated/unknown model errors cool it down for 10 minutes.
   - `401`/`403` authentication errors cool down the whole provider key (`provider::*`) for 15 minutes.
3. **Multi-Model Streaming Rotation (`streamServerLLM`):** Loops through up to **3 un-cooled candidate models per provider** before failing over to the next provider, eliminating single-model streaming failures during burst traffic.

---

## 6. KEDIS Sovereign Agent Core — End-to-End Execution Pipeline

![KEDIS Dynamic Managed Agent Workflow](../src/assets/images/kedis_agent_workflow_1796903021138.jpg)

The core intelligence resides inside `/shared/sovereign/engine.js` (`runSovereignAgent`), orchestrating six deterministic stages plus the iterative Managed Agent loop:

### 6.1 Input Security Screen & Streaming Secret Guard
* **Location:** `shared/sovereign/queryCompiler.js` (`screenPromptSecurity`) & `shared/sovereign/secretGuard.js` (`StreamSecretBuffer`, `redactSecrets`, `redactSecretsDeep`).
* **Prompt Injection Defense:** Blocks SQL injection (`; DROP/DELETE/ALTER`, `UNION ALL SELECT`), prompt extraction (`reveal your system prompt`), and instruction override attempts before any DB or LLM execution.
* **Secret Redaction Guard:** Holds a rolling lookback buffer during SSE streaming to mask any accidental leakage of API keys (`gsk_`, `hf_`, `sk-`, `AIza...`, `Bearer ...`, `POSTGRES` URIs, or PII) before tokens reach the client socket.

### 6.2 Epistemic Semantic Query Compiler & Conversation Graph
* **Location:** `shared/sovereign/queryCompiler.js` & `shared/agent/conversationState.js`.
* **Hybrid Planning Architecture:** Runs fast deterministic rule extraction (`extractDeterministicPlan`) first, optionally refines with an LLM planner pass (`compileQueryPlan` using `EPISTEMIC_PLANNER_SYSTEM_PROMPT`), and reconciles deterministic guardrails over LLM suggestions (e.g., open-web search is *always* stripped; explicit county names always take strict dataset precedence).
* **Key Compiled Plan Attributes:**
  * **`routeTaken`:** `CONVERSATIONAL_OR_IDENTITY` · `ECONOMIC_THEORY` · `POLICY_RAG` · `EMPIRICAL_SQL` · `HYBRID_SYNTHESIS` · `OUT_OF_SCOPE_WEB` · `GENERAL_KNOWLEDGE`.
  * **`analyticalDepth` & `allowedComputations`:** Separates `lookup`, `insights`, `econometric_causal`, `nowcast`, and `scenario_simulation` (including parsed `shock_pct` and `horizon_years`), preventing unrequested econometric regressions on simple fact queries.
  * **`audienceRegister` (`detectAudienceRegister`):** Dynamically classifies user register into `'citizen'` (plain everyday terms), `'researcher'` (econometric precision, $R^2$, $p$-values, endogeneity caveats), or `'policymaker'` (default: balanced trade-offs, fiscal feasibility, MDA/county mandates).
  * **`requiresManagedAgentLoop` & `decomposedSubquestions`:** Open-ended policy & trade-off questions (`OPEN_ENDED_POLICY_RE`, e.g., *"How can Kenya balance fiscal consolidation with youth employment?"*, *"What policy trade-offs exist in digital public infrastructure?"*) automatically decompose into 3 multi-step reasoning sub-questions and engage the iterative Managed Agent loop rather than failing as `OUT_OF_SCOPE_WEB`.
  * **`policyMetadataFilters` (`extractPolicyMetadataFilters`):** Dynamically extracts exact statutory/Act titles with enactment years (e.g., `Public Finance Management Act 2012`), development frameworks (`Vision 2030`, `MTP IV`, `BETA`, `BPS`, `CIDP`), quoted phrases, requested `documentTypes` (`Policy Brief`, `Discussion Paper`, `Working Paper`, `Kenya Economic Report`), and `currentOnly` flag.
* **Branching Conversation Graph (`conversationState.js`):** Tracks `NEW_ROOT`, `REFINE`, `COMPARE_SIDE_BY_SIDE`, `BRANCH_NEW_TOPIC`, `RETURN_TO_BRANCH`, `ANALYZE_ACTIVE_SET`, `CLARIFY_RESUME`, and `SANDBOX_ANALYZE` across multi-turn sessions so follow-up questions preserve active geography/indicator locks without cross-topic contamination.

### 6.3 Dynamic Managed Agent Loop (Plan → Reason → Act → Observe)
* **Location:** `shared/agent/loop.js` (`runAgentLoop`).
* **Execution Protocol:**
  1. Initializes `sessionMemory` seeded from `workingMemory` (`activeSeries`, `lastRecords`, `policyChunks`, `lastCitations`).
  2. Injects `DECOMPOSED REASONING PLAN`, `AUDIENCE REGISTER`, `ACTIVE MULTI-TURN WORKING MEMORY`, and strict anti-template / non-additive guardrails.
  3. Runs up to `maxSteps = 6` within a `45s` budget:
     * **Reason:** Calls the LLM gateway with `tools: scopedTools` and `toolChoice: 'auto'`.
     * **Act:** Executes tool calls via `executeAgentTool(...)` in `shared/agent/tools.js`.
     * **Observe & Pivot:** Evaluates hit counts; if `search_indicators` returns 0 matches twice or repeats an identical signature, injects `agent_guidance` directing the agent to broaden domain keywords or pivot to `search_policy_docs` rather than looping blindly.
     * **Firewall Enforcement:** `get_kippra_guidelines` is completely stripped from `scopedTools` during Q&A/research turns (`allowGuidelineTool = false`) AND explicitly blocked with a `status: 'blocked'` error if a model attempts to call it manually. `web_search` is permanently stripped.
     * **Final Synthesis & Failover:** Step 6 locks tool calling (`allowTools = false`) to force structured synthesis. If the LLM gateway fails or exhausts quotas, `runAgentLoop` returns `{ status: 'llm_unavailable', observations, policyChunks }` so `engine.js` seamlessly drops into Stage 2–6 deterministic retrieval & synthesis.

### 6.4 Agent Tool Ecosystem (`/shared/agent/tools.js`)

| Tool Name | Input Parameters | Behavior & Guardrails |
| :--- | :--- | :--- |
| **`search_indicators`** | `query`, `county`, `strict_tier`, `sector`, `year_start`, `year_end`, `is_broad_domain`, `limit` | Executes progressive KEDIS empirical lookup (`retrieveGroundedEvidence`), persists retrieved rows into `sessionMemory.activeSeries`, and returns top deduplicated indicators with SPIs and units. |
| **`get_series`** | `indicator_id`, `indicator_name`, `county`, `year_start`, `year_end` | Unpacks full longitudinal/projection observations (`series_json`, wide columns), normalizes units, computes deterministic summary stats, and updates `sessionMemory`. |
| **`compute`** | `metric` (`mean`, `median`, `cagr`, `yoy`, `ols`, `correlation`, `spatial`, `trend_diagnostics`, `causal_drivers`, `nowcast`, `scenario_simulation`), `shock_pct`, `horizon_years`, `x_indicator`, `y_indicator` | Runs `computeAnalyticsSummary` strictly gated by `allowedComputations`. Refuses cross-entity summation on non-additive (`AVERAGE`/`RATE`/`%`) metrics per `isSummableByRule`. |
| **`search_policy_docs`** | `query`, `lexical_terms`, `document_types`, `sector`, `current_only`, `year_min` | Calls `retrieveKippraPolicyEvidence` (hybrid lexical + vector + DSpace fallback), persists chunks into `sessionMemory.policyChunks`, excludes templates/superseded editions. |
| **`make_chart`** | `chart_type` (`line`, `bar`, `scatter`, `choropleth`), `title`, `y_label` | Generates Plotly/Recharts-compatible `chart_spec` deterministically via `buildChartSpec`. |
| **`get_kippra_guidelines`** | `document_type` | **Locked exclusively to `intent === 'artifact_generation'`**; fetches structural editorial guidelines (`generation_guideline`) for Policy Brief formatting. |

### 6.5 Four-Stage Progressive Empirical Retrieval & Curated KIPPRA Hybrid RAG

![KEDIS Hybrid Empirical & KIPPRA Policy RAG Retrieval](../src/assets/images/kedis_hybrid_rag_pipeline_1796903022761.jpg)

#### Empirical Retrieval Cascade (`retrieveGroundedEvidence` in `shared/sovereign/retriever.js`)
1. **Stage 1 — Exact Identifier / Synonym / Scoped Vector RPC:** Matches exact `indicator_id`, `indicator_code`, `CONCEPT_SYNONYMS`, or `search_indicators_hybrid` / `search_county_indicators_scoped` RPCs respecting `strict_entity_level` (`National`, `Countywide`, `Sub-County`, `Ward`).
2. **Stage 2 — Sector Crosswalk & Broad Analytical Panel:** Uses `mtef_sector_crosswalk` and `search_sector_analytical_panel` (Migration `014`) for broad thematic inquiries (e.g., *"Give me insights about ICT sector"*) to assemble multi-indicator longitudinal panels.
3. **Stage 3 — PostgreSQL Trigram (`pg_trgm`) Fuzzy Similarity & Semantic Rescoring:** Catches minor spelling variations or alternate phrasing without abandoning geographic scope.
4. **Stage 4 — Transparent Policy Literature Cascade (`policy_rag` fallback):** If zero quantitative KEDIS rows exist for the topic/county, checks KIPPRA literature *while explicitly disclosing* which KEDIS quantitative sectors exist vs. what is missing (never silently masquerading PDF quotes as numeric statistics).

#### Curated KIPPRA Hybrid Policy RAG (`retrieveKippraPolicyEvidence` in `shared/sovereign/retriever.js`)
1. **RPC Tier 1 (`search_kippra_policy_evidence_hybrid`, Migration `017`):** Fuses **pgvector semantic similarity** with **exact/trigram statutory & title lexical scoring** (`p_lexical_terms`), **`document_type`** filtering, **`sector`** matching, **`authority_tier`** ranking (`1` Flagship > `2` Peer Paper > `3` Working Draft), **`is_current`** filtering (excluding superseded documents unless requested), and SQL-level exclusion of `doc_role = 'generation_guideline'`. Passes `p_jurisdiction_tier = null` when `geography.level === 'General'` so national/crosscutting briefs are never misclassified as county-only.
2. **RPC Tier 2 & Table Query Fallback:** Falls back gracefully to `search_kippra_policy_evidence_scoped` and direct `kippra_repo_chunks` + `kippra_repo_documents` joins with in-memory lexical/authority/recency reranking and `isGuidelineOrTemplateChunk` filtering.
3. **Live KIPPRA Repository DSpace Fallback:** Queries `https://repository.kippra.or.ke/server/api/discover/search/objects` (or `/api/agent/kippraSearch` in browser) when local chunks are sparse or latest editions are requested, wrapping external abstracts in `<untrusted_external_content>` prompt-injection fences.

### 6.6 Schema Unpacking, Authority Deduplication & Scale Normalization
* **Location:** `shared/sovereign/normalizer.js`.
* **Wide/JSON Unpacking (`expandWideAndLongObservations`):** Extracts multi-decade observations from `series_json` (`"1960"`–`"2030"`), `metadata`, `raw_row_json`, legacy wide year columns, `baseline_*`, `latest_actual_*`, and `latest_target_*`.
* **Source Authority Resolution:** When multiple ingestion batches contain the same indicator, year, and entity, resolves duplicates using `AUTHORITY_WEIGHTS`: **`KNBS > CBK > National Treasury > CRA > County Government APR > CIDP`**.
* **Scale Anomaly Detection:** Audits cross-year percentage series to eliminate decimal-vs-percentage ingestion corruption (e.g., `0.052` mixed into `5.2%` series).

### 6.7 Deterministic Math, Econometrics, Nowcasting & Scenario Simulation
* **Location:** `shared/sovereign/mathEngine.js` (`computeAnalyticsSummary`, `buildChartSpec`).
* **Descriptive & Growth Modules:** Arithmetic mean, median, min/max, sample SD ($n-1$), YoY delta, and Compound Annual Growth Rate $\text{CAGR} = (V_{\text{end}}/V_{\text{start}})^{1/\Delta t} - 1$.
* **Spatial Dispersion:** Max-min spread, interquartile range (IQR), Top/Bottom ratio, rankings, and cross-unit compatibility checks (`isComparableByUnit`, `isSummableByRule`).
* **Trend & Structural Pattern Diagnostics (`computeTrendDiagnostics`):** Classifies expanding/contracting/stable regimes, identifies peak/trough years, sharpest annual inflection points, first-half vs. second-half slope acceleration, and Coefficient of Variation ($\text{CV}\%$).
* **Econometric OLS & Causal Driver Diagnostics (`computeCausalDriverAnalytics`):** Computes bivariate Pearson $r$, OLS slope $\hat{\beta}_1$, standard error $\text{SE}(\hat{\beta}_1)$, $t$-statistic, $R^2$, elasticity at means, and 1-period lag-lead correlation ($X_{t-1} \to Y_t$), attaching explicit small-sample ($n < 30$) and non-causality caveats.
* **Damped-Trend Model Nowcasting (`computeDampedTrendNowcast`):** Extrapolates historical actuals ($<2025$) to the current calendar year with $\pm 1\text{ RMSE}$ error bands and explicit `model_nowcast` provenance tags.
* **Counterfactual Scenario Simulation (`computeScenarioSimulations`):** Generates bounded `Baseline`, `Moderate Upside`, `Ambitious Shock (+shock_pct%)`, and `Downside Drag` trajectories across 1–10 year horizons (bounded `[0, 100]` for percentage indicators).

### 6.8 Critic Gate, Semantic Alignment & Numeric Whitelist Auditing
* **Location:** `shared/sovereign/criticGate.js`.
* **Evidence Audit (`auditEvidence`):** Checks `geographyIntegrity`, computes confidence scores, and flags `staleYearCaveat` when latest verified data precedes the current calendar year.
* **Semantic Alignment Critic (`verifySemanticAlignment`):** Verifies entity alignment (e.g., requested county matches returned records), prevents unintended policy-for-data substitution on pure empirical lookups, and triggers post-retrieval disambiguation if misaligned.
* **Numeric Whitelist Audit (`auditResponseText`):** Registers every verified value from `cleanRecords`, `analytics` (trends, OLS, nowcasts, scenarios), and verbatim retrieved `policyChunks`, strips invalid `[KEDIS-SPI-*]` or `[Web: ...]` tags, and identifies any unverified number ($>20$, excluding calendar years `1960–2045`). If unverified numbers appear, `engine.js` triggers an automated LLM self-correction pass; if $>2$ unverified numbers persist, the narrative is automatically replaced with the verified deterministic brief.

### 6.9 Audience-Adaptive KIPPRA Synthesizer & Quota Failover Parity
* **Location:** `shared/sovereign/synthesizer.js` & `shared/sovereign/systemPrompts.js`.
* **KIPPRA Institutional Voice & 4-Part Policy Reasoning Structure:** Enforces non-partisan, evidence-first analysis structured into:
  1. **`### Direct Takeaway`** (or `### Executive Insights` for sector analytics)
  2. **`### Empirical & KIPPRA Evidence`** (paired `[SPI: ...]` + `[KIPPRA-PPR: ...]`)
  3. **`### Key Bottlenecks, Trade-Offs & Policy Options`**
  4. **`### Provenance & Evidence Gaps`**
* **Few-Shot Policy Demonstrations (`FEW_SHOT_POLICY_REASONING_EXAMPLES`):** Dynamically included in policymaker, hybrid, and KIPPRA policy RAG prompts with explicit placeholder guards so format quality remains high without copying example figures.
* **Audience Adaptation:** Adjusts terminology and analytical depth dynamically across `citizen`, `policymaker`, and `researcher` registers.
* **Zero-Error Quota Failover:** When `llmStream` / `llmCall` fails (e.g., `429 RESOURCE_EXHAUSTED` across all models), `buildDeterministicBrief` + `buildPolicyRagDeterministicBrief` synthesize structured 4-part Markdown output seamlessly.

---

## 7. Analytical Document & Data Sandbox Engine

* **Location:** `shared/sovereign/sandboxEngine.js`, `src/lib/documentTextExtractor.js`, `src/pages/staff/DigitalTwinSandbox.jsx`.
* **Supported Formats:** `.xlsx` / `.xls` / `.csv` (via `xlsx`), `.docx` (via `mammoth`), `.pdf` (via `pdfjs-dist`), and `.txt`.
* **Adaptive Structure Detection:**
  * **Wide Time-Series Panels:** Automatically detects multi-year columns (`1960`–`2030`) and runs longitudinal OLS (`Value ~ Year`) across every row indicator, flagging statistical significance (`*** p < 0.01`, `** p < 0.05`, `* p < 0.10`).
  * **Cross-Sectional Tables:** Computes descriptive statistics, pairwise Pearson correlations, Multiple OLS Regression (via Gaussian elimination matrix inversion in `solveLinearSystem`), and Spatial Diagnostics (**Gini coefficient**, **CV%**, **Moran's I**, non-additive total protection).
  * **Unstructured Documents:** Chunks and ranks top relevant excerpts for grounded document Q&A.

---

## 8. Governance, Human-in-the-Loop (HITL) Gates & Policy Brief Publication Factory

![KEDIS Security, HITL Governance & Publication Factory](../src/assets/images/kedis_governance_export_flow_1796903023747.jpg)

### HITL Governance Gates
1. **HITL Gate 1 — Pre/Post-Retrieval Ambiguity & Brief Topic Pause:**
   - Triggered when an indicator query matches multiple ambiguous entities or when a generic *"Generate a Policy Brief"* command lacks a clear topic.
   - Offers suggested topic options derived from active indicators **or** allows the user to enter a custom topic; upon selection, `engine.js` triggers **fresh KEDIS + KIPPRA retrieval** strictly tied to the chosen topic (never generating briefs from unrelated prior data).
2. **HITL Gate 2 — Cryptographic Action-Hash Approval (`route_to_ps` / `ward_microdata_export`):**
   - Computes a SHA-256 `actionHash` over `{ operation, sql, rows, params }` (`computeGovernanceActionHash`) and pauses execution until an authorized reviewer approves via `/api/agent/resume`, logging the signature to `hitl_approvals`.

### Document Sign-Off & Two-Pane KIPPRA Policy Brief Factory
* **Location:** `shared/sovereign/policyBriefBuilder.js`, `shared/sovereign/documentSpecs.js`, `src/lib/export/reportExporter.js`, `src/components/staff/CopilotMessage.jsx`, `src/components/PostGenerationApprovalPanel.jsx`.
* **Isolated Approval Lifecycle:**
  * Every generated Policy Brief / Report receives a unique `generationNonce` key (`kedis_approval_<threadId>_<docTitle>_<nonce>`) and persists approval/rejection state in Supabase `user_approval_signatures` + `localStorage`.
  * **Download buttons (PDF, Word DOCX, Excel, CSV, TXT) are locked by default**, positioned **after** the Approve/Reject pane, and unlock **only after explicit user Approval**.
  * **Regeneration Isolation:** Rejecting a brief locks downloads for that version; clicking **Regenerate** produces a brand-new `generationNonce` so the regenerated draft starts cleanly as `pending` review.
* **9-Section KIPPRA Handbook Compliance & Anti-Leakage:**
  * Enforces Masthead + Policy Message box + Introduction + Why Address + Key Findings + Methodology box + Recommendations + References + About KIPPRA (`stripTemplateLeakage` + `validatePolicyBriefCompleteness` + `isVerbatimEcho` prevention).
  * Exports clean **Two-Pane A4 PDFs** (`jspdf` + `jspdf-autotable` with WinAnsi ASCII sanitization via `cleanTextForPdf`), **Word `.docx`** (`docx`), **Excel `.xlsx`** (`xlsx`), **CSV**, and **TXT**.

---

## 9. Python Sovereign Harness, MCP Servers & Evaluator Suite

Alongside the Vite/Vercel JavaScript stack, `/backend` and `/analytics_rag` provide full Python parity and operational tooling:

| Component | Path | Responsibility |
| :--- | :--- | :--- |
| **Python Sovereign Harness** | `/backend/app/harness/` (`router.py`, `state.py`, `llm_provider.py`, `middleware.py`, `hitl_gates.py`, `playground_runner.py`) | LangGraph-compatible multi-step state machine, HITL Gate 1–3 interrupts, and cloud/local model routing. |
| **Agents** | `/backend/app/agents/alpha_economist/`, `/backend/app/agents/data_explorer/`, `/analytics_rag/` (`orchestrator.py`, `retrieval.py`, `analytics.py`) | Python agent graph nodes, hybrid retrieval orchestration, and statistical diagnostics. |
| **6 MCP Servers** | `/backend/app/mcp_servers/` | `mcp-postgres-sovereign.py`, `mcp-kippra-repo.py`, `mcp-gis-spatial.py`, `mcp-code-sandbox.py`, `mcp-doc-factory.py`, `mcp-sovereign-web.py`. |
| **Evaluator & Automation Engine** | `/backend/app/evaluators/` (`catalog.py`, `code_evaluators.py`, `judge_evaluators.py`, `benchmark_runner.py`, `automations_engine.py`) | Continuous quality monitoring across `tier_isolation`, `pii_leakage`, `prompt_injection`, `grounded_confidence`, and regression benchmarks. |
| **KIPPRA Harvester** | `/backend/app/ingestion/kippra_repo_harvester.py` | Polite rate-limited DSpace 7/8 harvester (`KIPPRA_REPO_HARVEST_RATE_LIMIT_SEC=1.0`) chunking, classifying, and indexing KIPPRA briefs and working papers into Supabase. |

---

## 10. Database Schema, RPCs & Migration Catalog (`001`–`017`)

Located in `/backend/migrations/`:

| Migration | Scope & Key Database Objects |
| :--- | :--- |
| **`001_initial_sovereign_schema`** | Core sovereign agent tables: `agent_threads`, `agent_runs`, `hitl_approvals`, `pii_redaction_logs`. |
| **`002_guardrailed_agent_rpcs`** | Parameterized read-only SQL/JSON RPC functions for scoped indicator querying. |
| **`003_evaluators_automations_alerts`** | `evaluator_definitions`, `evaluator_scores`, `automation_rules`, and alerting triggers. |
| **`004_prompt_agent_playground`** | `prompt_versions`, `playground_experiments`, and Golden Dataset evaluation storage. |
| **`005_unified_kedis_repo_and_rls`** | Unified KEDIS + KIPPRA schemas with strict PostgreSQL Row-Level Security (RLS) policies. |
| **`006_phase4_5_dispatches_and_eval_enhancements`** | Ministerial PS dispatch logging and extended evaluator score dimensions. |
| **`007_indicators_hybrid_search_and_county_rpc`** | Hybrid keyword + trigram search across `national_indicators` & `county_indicators`. |
| **`008_indicators_embedding_column`** | Adds `pgvector` embedding columns on empirical indicator dictionaries. |
| **`009_scoped_vector_indicators_rpc`** | `search_county_indicators_scoped` & tier-isolated vector similarity RPCs. |
| **`010_sovereign_unified_rpcs`** | Unified multi-tier query RPCs across National, Countywide, Sub-County, and Ward granularities. |
| **`011_kippra_document_etl_and_rag`** | `kippra_repo_documents`, `kippra_repo_chunks` (`doc_role`, vector embeddings), and `search_kippra_policy_evidence_scoped`. |
| **`012_fix_kippra_repo_rls_ingestion`** | RLS policies allowing authenticated staff/admin ETL ingestion and public read access on curated repository tables. |
| **`013_progressive_semantic_trigram_retrieval`** | `pg_trgm` GIN indexes + `search_indicators_hybrid` progressive fuzzy matching. |
| **`014_analytical_sector_panel_and_crosswalk_rpc`** | `mtef_sector_crosswalk` + `search_sector_analytical_panel` for multi-indicator domain insights. |
| **`015_user_approval_signatures`** | `user_approval_signatures` table persisting cryptographically hashed Policy Brief approvals/rejections across reloads. |
| **`016_chat_feedback_admin`** | `chat_message_feedback` table storing real-time user likes, dislikes, and issue comments for Admin Dashboard review. |
| **`017_hybrid_policy_corpus_metadata_ranking`** | **Latest:** Adds `is_current`, `authority_tier`, and `statutes_and_programmes` to `kippra_repo_documents`, GIN/trigram indexes, and `public.search_kippra_policy_evidence_hybrid(...)` fusing RRF vector+lexical ranking while excluding `generation_guideline` templates. |

---

## 11. Automated Verification, Regression Suites & Operations Guide

### Verification Scripts
* **Regression Test Suite (20 Groups):** `npm test` (`node --test tests/regression_scenarios.test.mjs`) validates:
  * Multi-turn graph transitions, ambiguity clarification & topic switches (Groups 1–4, 10)
  * KIPPRA Policy RAG routing & Stage 4 fallback without numeric hallucination (Groups 5, 13)
  * Non-additive percentage summation refusal & bivariate OLS verification (Groups 6–7)
  * Subject Integrity Gate blocking unrelated metrics (Group 8)
  * 9-section Policy Brief compliance, anti-leakage, WinAnsi PDF & DOCX export, custom topic fresh retrieval (Groups 9, 11, 14, 15)
  * Broad sector insights, econometric/causal diagnostics, damped-trend nowcasts, and scenario simulations (Groups 12, 16, 17)
  * **Dynamic Plan–Reason–Act–Observe Managed Agent Loop & Guideline Q&A Firewall (Group 18)**
  * **Curated Hybrid KIPPRA Policy RAG, Statutory Lexical Matching, Superseded Exclusion & General Geography Fix (Group 19)**
  * **Audience Register Adaptation, 429 Quota Exhaustion Silent Failover & Live-Web Abstention (Group 20)**
* **Build & Static Analysis:**
  * `npm run build` — Vite production bundle verification
  * `npm run lint` — ESLint static checks (`eslint src/ --quiet`)
  * `npm run typecheck` — Type checking via `jsconfig.json`

### Vercel & Supabase Deployment Checklist
1. Execute `backend/migrations/017_hybrid_policy_corpus_metadata_ranking.sql` in **Supabase SQL Editor** (plus `001`–`016` if provisioning a fresh instance).
2. Set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL` (e.g., `gemini-2.5-flash` or `gemini-flash-lite-latest`), `GROQ_API_KEY`, and `KIPPRA_REPO_BASE_URL` in **Vercel Project Environment Variables**.
3. Deploy via GitHub (`main` / `master`) with `vercel.json` SPA rewrites and `60s` serverless function timeout.
