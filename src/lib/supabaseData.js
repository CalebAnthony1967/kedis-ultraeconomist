/**
 * ============================================================================
 * KEDIS UltraEconomist — Sovereign Intelligence Access Layer (v14.0 Production)
 * ============================================================================
 * Backend: Supabase (PostgreSQL + pgvector)
 * AI: Sovereign Open-Source Inference (Llama-3 & Embeddings via HF)
 * Standards: FAIR, CIA Triad, KDPA, SDMX
 * ============================================================================
 */

import { supabase } from './supabaseClient';
import { runUnifiedAgent } from './ai/agentClient';

/**
 * GENERIC CRUD FACTORY
 * Provides standardized methods for all system entities
 */
const createEntity = (tableName) => ({
  async list(sort = '-created_at', limit = 100) {
    let query = supabase.from(tableName).select('*');
    if (sort) {
      const isDesc = sort.startsWith('-');
      const column = isDesc ? sort.substring(1) : sort;
      query = query.order(column, { ascending: !isDesc });
    }
    const { data, error } = await query.limit(limit);
    if (error) throw error;
    return data;
  },
  async get(id) {
    const { data, error } = await supabase.from(tableName).select('*').eq('id', id).single();
    if (error) throw error;
    return data;
  },
  async create(payload) {
    const { data, error } = await supabase.from(tableName).insert(payload).select().single();
    if (error) throw error;
    return data;
  },
  async update(id, payload) {
    const { data, error } = await supabase.from(tableName).update(payload).eq('id', id).select().single();
    if (error) throw error;
    return data;
  },
  async delete(id) {
    const { error } = await supabase.from(tableName).delete().eq('id', id);
    if (error) throw error;
    return true;
  }
});

/**
 * EXPORT 1: supabaseEntities
 * Primary data access for standard UI pages
 */
export const supabaseEntities = {
  Indicator: createEntity('indicators'),
  WardData: createEntity('ward_data'),
  DataIngestionJob: createEntity('data_ingestion_jobs'),
  DataConnector: createEntity('data_connectors'),
  AuditLog: createEntity('audit_logs'),
  SDGTarget: createEntity('sdg_targets'),
  CopilotConversation: createEntity('copilot_conversations'),
  ReportDraft: createEntity('report_drafts'),
  PolicyScenario: createEntity('policy_scenarios'),
  CitizenFeedback: createEntity('citizen_feedback'),
  User: createEntity('profiles'),
};

/**
 * EXPORT 2: lakehouse
 * Specialized intelligence orchestration (Silo-healing, AI, Causal modeling)
 */
export const lakehouse = {
  
  ingestion: {
    /** SILO-HEALING: Resolves fragmentation via Supabase Edge Function */
    async healAndSync(fileData, mcdaName) {
      const { data, error } = await supabase.functions.invoke('process-silo', {
        body: { payload: fileData, mcda: mcdaName }
      });
      if (error) throw error;
      
      await lakehouse.governance.logInstitutionalEvent('DATA_SYNC', `Silo-healing completed for ${mcdaName}`);
      return data;
    },

    /** Registers metadata under FAIR principles */
    async registerDataset(mcdaInfo, tableId, hash) {
      const spi = `SPI-KE-${crypto.randomUUID().substring(0, 8).toUpperCase()}`;
      const { data, error } = await supabase.from('master_pool').insert({
        spi, mcda: mcdaInfo.name, category: mcdaInfo.category, 
        data_table: tableId, integrity_hash: hash, timestamp: new Date().toISOString(),
        fair_score: 1.0, is_anonymized: true
      }).select().single();
      if (error) throw error;
      return data;
    }
  },

  intelligence: {
    /** POLICY RAG: Delegates to authenticated server Sovereign Agent orchestrator */
    async getGroundedPolicyAdvice(userQuery) {
      try {
        const result = await runUnifiedAgent({ query: userQuery, surface: 'alpha_economist' });
        if (result?.answer) return result.answer;
      } catch {
        // fallback handled below
      }
      return "AlphaEconomist System Alert: Recalibrating causal models. Please retry.";
    },

    async invokeSovereignLLM(query, context, data) {
      const sysPrompt = `You are AlphaEconomist. Answer using ONLY this context:\nContext: ${JSON.stringify(context)}\nEvidence: ${JSON.stringify(data)}`;
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData?.session?.access_token || '';
        const resp = await fetch('/api/agent/llm', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            messages: [
              { role: 'system', content: sysPrompt },
              { role: 'user', content: query },
            ],
            temperature: 0.1,
            maxTokens: 400,
          }),
        });
        if (resp.ok) {
          const out = await resp.json();
          if (out?.content) return out.content;
        }
      } catch {
        // fallback to Supabase Edge Function
      }
      const { data: fnData } = await supabase.functions.invoke('invoke llm', {
        body: { system_prompt: sysPrompt, user_prompt: query, temperature: 0.1 },
      });
      return fnData?.response || '';
    }
  },

  dissemination: {
    async getRegistry(persona = 'Citizen') {
      let query = supabase.from('master_pool').select('mcda, category, timestamp, spi');
      if (persona === 'Independent Researcher') query = query.select('*');
      const { data, error } = await query;
      if (error) throw error;
      return data;
    }
  },

  governance: {
    async logInstitutionalEvent(action, details) {
      const { data: { user } } = await supabase.auth.getUser();
      await supabase.from('audit_logs').insert({
        user_id: user?.id, action, details, timestamp: new Date().toISOString()
      });
    }
  }
};

export default supabaseEntities;