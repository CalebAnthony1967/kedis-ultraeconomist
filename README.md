# KEDIS — Kenya Economic Data & Intelligence System (*AlphaEconomist*)

**KEDIS** is a sovereign, evidence-grounded public policy and economic intelligence platform built for the **Kenya Institute for Public Policy Research and Analysis (KIPPRA)**—a statutory State Agency under the **State Department for Economic Planning** (The National Treasury & Economic Planning). Spanning **National, 47-County, Sub-County, and Ward** tiers, KEDIS fuses verified official Kenyan data (`KNBS`, `CBK`, `National Treasury`, `CRA`, `CIDP/APR`) with the **[KIPPRA Public Policy Repository](https://repository.kippra.or.ke/)** to move policy teams from question to certified decision brief in seconds instead of weeks.

![KEDIS Executive Pitch & Step-by-Step Query-to-Output Workflow](src/assets/images/kedis_executive_pitch_workflow_v2_1796904128188.jpg)

---

## The Problem → The Build → Outcomes

* **The Problem:** Policy analysts and county planners lose weeks reconciling siloed 47-county spreadsheets and PDFs, while off-the-shelf AI tools invent statistics, conflate National vs. County figures, lack audit trails, and expose sovereign workflows to single-vendor blackouts.
* **The Build:** A **7-step Sovereign Agent Pipeline** pairing a dynamic **Plan → Reason → Act → Observe** reasoning engine and **Hybrid KEDIS + KIPPRA RAG** with **100% deterministic econometric math (`mathEngine.js`)**, a **Critic Gate numeric audit**, **multi-provider + local vLLM failover**, and **Human-in-the-Loop cryptographic sign-off** before exporting PDF/Word/Excel deliverables.
* **Outcomes:** Zero hallucinated numbers, >90% faster policy brief production, National-to-Ward spatial accuracy, full DPA/RLS auditability, and seamless cloud-to-on-premise sovereignty for the State Department for Economic Planning and institutional partners.

---

## Core Documentation

* **[Executive Pitch, Step-by-Step User Journey & Full Technical System Documentation (`docs/SYSTEM_ARCHITECTURE.md`)](docs/SYSTEM_ARCHITECTURE.md)** — Covers both plain-English walkthroughs for government leaders/investors and complete architectural deep-dives (diagrams, Managed Agent loop, Hybrid KIPPRA RAG, Deterministic Math & Econometrics, Critic Gate, Sandbox Engine, HITL Governance, Policy Brief Factory, Python MCP Harness, and SQL Migrations `001`–`017`).

![KEDIS System Architecture](src/assets/images/kedis_system_architecture_1796903019844.jpg)

---

## Key Capabilities

1. **Dynamic Managed Agent (`shared/agent/loop.js` + `shared/sovereign/engine.js`):**
   - Executes iterative **Plan → Reason → Act → Observe → Verify** cycles over structured KEDIS SQL/vector tables and KIPPRA literature.
   - Adapts tone and depth dynamically across **`policymaker`**, **`citizen`**, and **`researcher`** registers.
   - Enforces zero open-web search and blocks editorial templates (`generation_guideline`) from leaking into Q&A.
2. **4-Stage Empirical & Curated Hybrid KIPPRA Policy RAG (`shared/sovereign/retriever.js`):**
   - Combines `pgvector` semantic similarity, `pg_trgm` fuzzy matching, statutory/Act lexical scoring, `authority_tier` & recency ranking, `is_current` filtering, and live DSpace fallback.
3. **Deterministic Econometrics & Analytics (`shared/sovereign/mathEngine.js` & `sandboxEngine.js`):**
   - Computes descriptive stats, spatial Gini/IQR/Moran's I, bivariate/panel OLS regressions, causal lag-lead associations, damped-trend nowcasts, and bounded counterfactual scenarios strictly in code—verified by `shared/sovereign/criticGate.js`.
4. **Resilient Multi-Provider LLM Gateway (`api/_lib/llmGateway.js`):**
   - Automatic model-level cooldown tracking and streaming rotation across **Gemini**, **Groq**, **OpenRouter**, **HuggingFace**, **OpenAI**, and optional **Local vLLM**, with silent deterministic fallback on `429` quota exhaustion.
5. **HITL Governance & KIPPRA Policy Brief Factory:**
   - Cryptographic SHA-256 Gate 2 approvals (`route_to_ps`, `ward_microdata_export`), persistent approve/reject document sign-off (`user_approval_signatures`), and gated exports to 2-Pane A4 PDF, Word (`.docx`), Excel (`.xlsx`), CSV, and TXT.

---

## Quick Start & Development

```bash
# Install dependencies
npm install

# Run development server
npm run dev

# Run 20-group sovereign agent & export regression suite
npm test

# Production build & lint check
npm run build && npm run lint
```

### Required Environment Variables (`.env.example`)
Configure client variables (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`) and server-side Vercel secrets (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GROQ_API_KEY`, `KIPPRA_REPO_BASE_URL`). Never expose provider API keys with a `VITE_` prefix.

### Database Migrations (`/backend/migrations/`)
Execute sequential SQL migrations `001` through `017` in Supabase SQL Editor (`017_hybrid_policy_corpus_metadata_ranking.sql` enables `search_kippra_policy_evidence_hybrid`).
