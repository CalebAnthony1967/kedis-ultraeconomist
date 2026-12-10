-- ============================================================================
-- KEDIS Sovereign Platform — Migration 008 (Indicator Catalog Vector Embeddings)
-- Adds vector(384) embedding column to public.indicators and HNSW index
-- Target: PostgreSQL 15+ / Supabase with pgvector extension
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "vector";

-- 1. Add vector embedding column to public.indicators
ALTER TABLE public.indicators
    ADD COLUMN IF NOT EXISTS embedding VECTOR(384);

-- 2. Create HNSW index for fast approximate nearest neighbor vector search on indicator catalog
CREATE INDEX IF NOT EXISTS idx_indicators_embedding_hnsw
    ON public.indicators
    USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);
