/**
 * Vercel Serverless Health Check: /api/agent/health
 */

import { getAvailableProviders } from '../_lib/llmGateway.js';

export default function handler(req, res) {
  const providers = getAvailableProviders();
  return res.status(200).json({
    status: 'ok',
    runtime: 'vercel-serverless',
    providers,
    llmReady: Boolean(providers.groq || providers.gemini || providers.openai || providers.openrouter || providers.huggingface || providers.local),
    timestamp: new Date().toISOString(),
  });
}
