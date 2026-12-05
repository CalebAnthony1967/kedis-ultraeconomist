import { useState, useCallback } from 'react';
import { classifyQuery } from '@/lib/ai/classifier';

/**
 * AI Search Hook – Converts natural language to guardrailed Explorer filters
 * Uses the unified Sovereign Query Compiler (zero dead edge function calls).
 */
export function useAISearch() {
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState(null);
  const [classification, setClassification] = useState(null);

  const translateQuery = useCallback(async (query) => {
    if (!query || query.trim().length === 0) return null;

    setIsProcessing(true);
    setError(null);

    try {
      const plan = await classifyQuery(query);
      const result = {
        searchTerm: plan.searchTerm || '',
        entities: plan.topicConcepts || [],
        geography: plan.geography_name || plan.geography || 'national',
        countyCodes: plan.countyCodes || [],
        entityLevel: plan.entityLevel || ['National', 'County'],
        yearStart: plan.yearStart || null,
        yearEnd: plan.yearEnd || null,
        indicators: plan.topicConcepts || [],
        plan,
      };

      setClassification(result);
      return result;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setIsProcessing(false);
    }
  }, []);

  return {
    translateQuery,
    isProcessing,
    error,
    classification,
  };
}
