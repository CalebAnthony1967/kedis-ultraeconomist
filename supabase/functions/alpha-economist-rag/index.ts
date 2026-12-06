/**
 * ============================================================================
 * KEDIS UltraEconomist — Guardrailed AlphaEconomist RAG Edge Function
 * ============================================================================
 * Primary: Groq (Llama 3.3 70B)
 * Secondary: HuggingFace Active Router (v1 OpenAI-compatible)
 * Fallback: Structured Deterministic Brief (never raw unranked dumps)
 * ============================================================================
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'what', 'which', 'in', 'on', 'at', 'to', 'for', 'of',
  'with', 'by', 'from', 'and', 'or', 'show', 'list', 'give', 'tell', 'current', 'latest', 'now',
  'kenya', 'national', 'county', 'counties', 'data', 'indicator', 'indicators', 'percent', 'rate',
])

const COUNTY_MAP: Record<string, { code: string; name: string }> = {
  nairobi: { code: '047', name: 'Nairobi' },
  mombasa: { code: '001', name: 'Mombasa' },
  kisumu: { code: '042', name: 'Kisumu' },
  nakuru: { code: '032', name: 'Nakuru' },
  kiambu: { code: '022', name: 'Kiambu' },
  meru: { code: '012', name: 'Meru' },
  kilifi: { code: '003', name: 'Kilifi' },
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const body = await req.json()
    const { query, history = [], filters = {}, conversationId = null } = body

    if (!query || query.trim().length === 0) {
      return new Response(
        JSON.stringify({ error: 'Query is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const authHeader = req.headers.get('Authorization')
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      authHeader ? (Deno.env.get('SUPABASE_ANON_KEY') ?? '') : (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''),
      authHeader ? { global: { headers: { Authorization: authHeader } } } : undefined
    )

    const lower = query.toLowerCase()
    let detectedCounty: { code: string; name: string } | null = null
    for (const [k, v] of Object.entries(COUNTY_MAP)) {
      if (new RegExp(`\\b${k}\\b`, 'i').test(lower)) {
        detectedCounty = v
        break
      }
    }

    const targetLevel = detectedCounty ? 'County' : 'National'
    const concepts = lower
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && w !== detectedCounty?.name.toLowerCase())
      .slice(0, 5)

    let supabaseQuery = supabase
      .from('indicators')
      .select('id, name, year, value, unit, source_mcda, spi, entity_level, county_code, county_name, sector')
      .eq('is_hidden', false)
      .ilike('entity_level', targetLevel)
      .order('year', { ascending: false })
      .limit(100)

    if (detectedCounty) {
      supabaseQuery = supabaseQuery.eq('county_code', detectedCounty.code)
    } else if (filters?.countyCodes?.length > 0) {
      supabaseQuery = supabaseQuery.in('county_code', filters.countyCodes)
    }

    if (filters?.yearStart) supabaseQuery = supabaseQuery.gte('year', filters.yearStart)
    if (filters?.yearEnd) supabaseQuery = supabaseQuery.lte('year', filters.yearEnd)

    if (concepts.length > 0) {
      const searchCondition = concepts.map((term) => `name.ilike.%${term}%`).join(',')
      supabaseQuery = supabaseQuery.or(searchCondition)
    }

    const { data: indicators, error: retrievalError } = await supabaseQuery
    if (retrievalError) {
      console.error('Retrieval error:', retrievalError)
    }

    // Deduplicate and drop scale artifacts (e.g., 0.052 vs 5.2 Per cent)
    const rawRows = indicators || []
    const dedupMap = new Map()
    for (const row of rawRows) {
      const k = `${String(row.name || '').toLowerCase()}||${row.year}||${row.county_code || 'KE'}`
      const existing = dedupMap.get(k)
      if (!existing) {
        dedupMap.set(k, row)
      } else {
        const curVal = Number(row.value)
        const prevVal = Number(existing.value)
        if (curVal >= 1 && prevVal > 0 && prevVal < 1 && Math.abs(prevVal * 100 - curVal) < 0.05) {
          dedupMap.set(k, row)
        }
      }
    }
    const retrievedData = Array.from(dedupMap.values())

    const contextData = retrievedData.slice(0, 15).map((ind) => {
      const value = ind.value !== null && ind.value !== undefined
        ? typeof ind.value === 'number'
          ? ind.value.toLocaleString(undefined, { maximumFractionDigits: 2 })
          : ind.value
        : 'N/A'
      return `- ${ind.name} [${ind.county_name || 'Kenya (National)'}, ${ind.entity_level || targetLevel}] (${ind.year}): ${value} ${ind.unit || ''} | Source: ${ind.source_mcda || 'KNBS'} | SPI: ${ind.spi || 'N/A'}`
    }).join('\n')

    const historyContext = history && history.length > 0
      ? history.slice(-4).map((m: { role: string; content: string }) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n')
      : 'No previous conversation.'

    let answer = ''
    let provider = 'deterministic_brief'
    let citations: string[] = []

    const groqApiKey = Deno.env.get('GROQ_API_KEY')
    const hfToken = Deno.env.get('HF_TOKEN')

    if (retrievedData.length === 0) {
      answer = detectedCounty
        ? `No verified **${targetLevel}-level** indicators matched your query for **${detectedCounty.name}** in the accessible repository scope. National indicators were not substituted.`
        : `No verified indicators matched "${concepts.join(', ') || query}" in the repository.`
      provider = 'guardrail_gate'
    } else {
      if (groqApiKey && !groqApiKey.startsWith('gsk_PASTE')) {
        try {
          const groqResponse = await callGroq(groqApiKey, query, contextData, historyContext)
          if (groqResponse) {
            answer = groqResponse.answer
            provider = 'groq'
            citations = groqResponse.citations
          }
        } catch (e) {
          console.warn('Groq failed:', e.message)
        }
      }

      if (!answer && hfToken && !hfToken.startsWith('hf_PASTE')) {
        try {
          const hfResponse = await callHuggingFaceRouter(hfToken, query, contextData, historyContext)
          if (hfResponse) {
            answer = hfResponse.answer
            provider = 'huggingface'
            citations = hfResponse.citations
          }
        } catch (e) {
          console.warn('HuggingFace failed:', e.message)
        }
      }

      if (!answer) {
        answer = generateDeterministicBrief(query, retrievedData)
        provider = 'deterministic_brief'
        citations = retrievedData.slice(0, 8).map((ind) => ind.spi).filter(Boolean)
      }
    }

    if (conversationId && answer) {
      try {
        const { data: existing } = await supabase
          .from('copilot_conversations')
          .select('messages')
          .eq('id', conversationId)
          .single()
        if (existing) {
          await supabase
            .from('copilot_conversations')
            .update({
              messages: [...(existing.messages || []), { role: 'user', content: query }, { role: 'assistant', content: answer }],
              updated_at: new Date().toISOString(),
            })
            .eq('id', conversationId)
        }
      } catch (e) {
        console.warn('Failed to save conversation:', e)
      }
    }

    return new Response(
      JSON.stringify({
        answer,
        provider,
        citations: citations.slice(0, 10),
        data: retrievedData.slice(0, 15),
        context_count: retrievedData.length,
        suggested_questions: [],
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  } catch (error) {
    return new Response(
      JSON.stringify({ error: error.message || 'Internal server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})

async function callGroq(apiKey: string, query: string, data: string, history: string) {
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages: [
        {
          role: 'system',
          content: `You are AlphaEconomist, Kenya's senior economic advisor.
Use ONLY the verified observations provided. Cite KEDIS-SPI-* codes when available.
If the latest year in the data is older than the current year when the user asks for "current" figures, state that caveat clearly in your opening sentence.
Format tables cleanly in Markdown.`,
        },
        {
          role: 'user',
          content: `Question: ${query}\n\nVerified Data:\n${data}\n\nPrevious Conversation:\n${history}`,
        },
      ],
      temperature: 0.25,
      max_tokens: 900,
    }),
  })

  if (!response.ok) {
    throw new Error(`Groq API error: ${response.status}`)
  }

  const result = await response.json()
  const content = result.choices?.[0]?.message?.content || ''
  const citations = content.match(/KEDIS-SPI-[A-Z0-9-]+/g) || []
  return { answer: content, citations }
}

async function callHuggingFaceRouter(token: string, query: string, data: string, history: string) {
  const response = await fetch('https://router.huggingface.co/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'mistralai/Mistral-7B-Instruct-v0.3',
      messages: [
        {
          role: 'system',
          content: 'You are AlphaEconomist, Kenya sovereign economic advisor. Answer strictly using the verified data and cite KEDIS-SPI-* IDs.',
        },
        {
          role: 'user',
          content: `Question: ${query}\n\nVerified Data:\n${data}\n\nHistory:\n${history}`,
        },
      ],
      temperature: 0.25,
      max_tokens: 900,
    }),
  })

  if (!response.ok) {
    throw new Error(`HF Router error: ${response.status}`)
  }

  const result = await response.json()
  const content = result.choices?.[0]?.message?.content || ''
  const citations = content.match(/KEDIS-SPI-[A-Z0-9-]+/g) || []
  return { answer: content.trim(), citations }
}

function generateDeterministicBrief(query: string, data: any[]) {
  const rows = data.slice(0, 10).map((ind) => {
    const val = ind.value !== null && ind.value !== undefined ? ind.value : 'N/A'
    return `| ${ind.name} | ${ind.county_name || 'Kenya (National)'} | ${ind.year || '—'} | ${val} | ${ind.unit || '—'} | ${ind.source_mcda || 'KNBS'} |`
  }).join('\n')

  return `### Verified Indicators for "${query}"\n\n| Indicator | Geography | Year | Value | Unit | Source |\n| :--- | :--- | ---: | ---: | :--- | :--- |\n${rows}`
}
