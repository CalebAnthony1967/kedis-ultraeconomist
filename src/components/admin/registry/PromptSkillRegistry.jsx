import React, { useState, useEffect, useCallback } from 'react';
import { GitBranch, Terminal, RefreshCw } from 'lucide-react';
import { supabase } from '@/lib/supabaseClient';
import { PROMPT_REGISTRY_BUNDLES } from '../../../../shared/sovereign/playgroundRunner.js';

const REGISTRY_STORAGE_KEY = 'kedis_prompt_registry_commits_v1';

function loadLocalCommits() {
  try {
    const raw = localStorage.getItem(REGISTRY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function PromptSkillRegistry({ activeSurface = 'all', onOpenInPlayground }) {
  const [remoteCommits, setRemoteCommits] = useState([]);
  const [localCommits] = useState(loadLocalCommits);
  const [selectedId, setSelectedId] = useState(PROMPT_REGISTRY_BUNDLES[0].id);
  const [loading, setLoading] = useState(false);

  const loadCommits = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await supabase
        .from('prompt_registry_commits')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(40);
      if (Array.isArray(data)) setRemoteCommits(data);
    } catch {
      // built-ins remain available
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCommits();
  }, [loadCommits]);

  // Merge unique bundles with priority: local commits > built-ins > remote records
  const mergedMap = new Map();
  for (const b of PROMPT_REGISTRY_BUNDLES) mergedMap.set(b.id, b);
  for (const b of localCommits) mergedMap.set(b.id, b);
  for (const r of remoteCommits) {
    const key = `${r.prompt_slug || r.id}_${r.commit_sha || r.version}`;
    if (!mergedMap.has(key)) {
      mergedMap.set(key, {
        id: key,
        agent: r.agent_surface || 'data_explorer',
        version: r.version || 'v1.0.0',
        commitSha: r.commit_sha || 'remote',
        tag: 'committed',
        label: `${r.prompt_slug || 'prompt'} (${r.version} · ${r.commit_sha || 'sha'})`,
        description: r.commit_message || 'Committed from Playground IDE',
        messages: Array.isArray(r.messages_json) ? r.messages_json : [],
        defaultTools: [],
      });
    }
  }

  const allBundles = Array.from(mergedMap.values()).filter(
    (b) => activeSurface === 'all' || b.agent === activeSurface
  );
  const activeBundle = allBundles.find((b) => b.id === selectedId) || allBundles[0] || PROMPT_REGISTRY_BUNDLES[0];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div>
          <h3 className="text-base font-bold font-heading text-foreground flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-primary" />
            Prompt &amp; SKILL.md Version Registry ({allBundles.length})
          </h3>
          <p className="text-xs text-muted-foreground">
            Immutable commits for KEDIS Data Explorer, KEDIS Alpha Economist Agent, and econometric/spatial skill bundles.
          </p>
        </div>
        <button
          type="button"
          onClick={loadCommits}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-white text-xs font-medium hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Commits
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-5 space-y-2">
          {allBundles.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setSelectedId(b.id)}
              className={`w-full text-left rounded-xl border p-3.5 transition-colors ${
                activeBundle?.id === b.id ? 'border-primary bg-primary/5' : 'border-border bg-white hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground truncate">{b.label}</span>
                <span className="text-[11px] font-mono text-primary whitespace-nowrap shrink-0">{b.tag || 'version'}</span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-1 line-clamp-2">{b.description}</p>
            </button>
          ))}
        </div>

        <div className="lg:col-span-7">
          {activeBundle && (
            <div className="rounded-xl border border-border bg-white p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
                <div>
                  <h4 className="text-sm font-bold text-foreground">{activeBundle.label}</h4>
                  <p className="text-xs text-muted-foreground font-mono tabular-nums mt-0.5">
                    Agent: {activeBundle.agent} · Version: {activeBundle.version} · SHA: {activeBundle.commitSha}
                  </p>
                </div>
                {onOpenInPlayground && (
                  <button
                    type="button"
                    onClick={() => onOpenInPlayground(activeBundle)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 whitespace-nowrap shrink-0"
                  >
                    <Terminal className="w-3.5 h-3.5" />
                    Open in Playground
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                {(activeBundle.messages || []).map((m, idx) => (
                  <div key={m.id || idx} className="rounded-lg border border-border bg-slate-50/70 p-3 space-y-1">
                    <div className="text-[11px] font-semibold font-mono text-slate-700">{m.role}</div>
                    <pre className="text-xs font-mono text-slate-800 whitespace-pre-wrap leading-relaxed">
                      {m.content || (m.variable_name ? `Placeholder {{${m.variable_name}}}` : JSON.stringify(m.tool_calls || [], null, 2))}
                    </pre>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
