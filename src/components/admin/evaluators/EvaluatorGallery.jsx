import React, { useState, useMemo } from 'react';
import {
  Search, Play, Trash2, Plus, ShieldAlert, CheckCircle2, Code2, Sparkles, SlidersHorizontal,
} from 'lucide-react';
import { EVALUATOR_SECTIONS } from '../../../../shared/sovereign/evaluatorSuite.js';

export default function EvaluatorGallery({
  templates = [],
  evaluators = [],
  activeSurface = 'all',
  onSelectTemplate,
  onTestEvaluator,
  onToggleEvaluator,
  onDeleteEvaluator,
}) {
  const [searchTerm, setSearchTerm] = useState('');
  const [scopeFilter, setScopeFilter] = useState('All');
  const [kindFilter, setKindFilter] = useState('All');
  const [activeSectionFilter, setActiveSectionFilter] = useState('All');

  const filteredTemplates = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return templates.filter((t) => {
      if (activeSectionFilter !== 'All' && t.section !== activeSectionFilter) return false;
      if (scopeFilter !== 'All' && t.scope !== scopeFilter) return false;
      if (kindFilter === 'Code' && t.badgeType !== 'Code' && t.evaluatorKind !== 'code') return false;
      if (kindFilter === 'LLM-as-a-Judge' && t.badgeType !== 'LLM-as-a-Judge' && t.evaluatorKind !== 'llm_judge') return false;
      if (kindFilter === 'SyncGate' && t.syncGatePhase === 'none') return false;
      if (q) {
        const hay = `${t.name} ${t.description} ${t.section} ${t.badgeType}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [templates, searchTerm, scopeFilter, kindFilter, activeSectionFilter]);

  const sectionsWithItems = useMemo(() => {
    return EVALUATOR_SECTIONS.map((sec) => ({
      section: sec,
      items: filteredTemplates.filter((t) => t.section === sec),
    })).filter((grp) => grp.items.length > 0);
  }, [filteredTemplates]);

  const visibleActiveEvaluators = useMemo(() => {
    return evaluators.filter(
      (ev) => !activeSurface || activeSurface === 'all' || ev.surface === 'all' || ev.surface === activeSurface
    );
  }, [evaluators, activeSurface]);

  return (
    <div className="space-y-8">
      {/* Active Evaluators High-Density Table */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold font-heading text-foreground">
              Active Configured Evaluators ({visibleActiveEvaluators.length})
            </h3>
            <p className="text-xs text-muted-foreground">
              Live synchronous security gates and scheduled quality evaluators scoped to {activeSurface === 'all' ? 'all surfaces' : activeSurface}.
            </p>
          </div>
        </div>

        <div className="border border-border rounded-xl overflow-x-auto bg-white">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-border text-[11px] font-semibold text-muted-foreground">
                <th className="py-2.5 px-3">Evaluator</th>
                <th className="py-2.5 px-3">Scope / Type</th>
                <th className="py-2.5 px-3">Surface</th>
                <th className="py-2.5 px-3">Execution Mode</th>
                <th className="py-2.5 px-3 text-right">Pass Rate</th>
                <th className="py-2.5 px-3 text-right">Runs</th>
                <th className="py-2.5 px-3">State</th>
                <th className="py-2.5 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {visibleActiveEvaluators.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-6 text-center text-muted-foreground">
                    No active evaluators configured. Add one from the 9-section gallery below or click &ldquo;+ New Evaluator&rdquo;.
                  </td>
                </tr>
              ) : (
                visibleActiveEvaluators.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-foreground">{ev.name}</div>
                      <div className="text-[11px] text-muted-foreground truncate max-w-xs">{ev.section}</div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                      <span>{ev.scope}</span>
                      <span className="mx-1.5 text-slate-300">·</span>
                      <span className="font-mono text-[11px]">{ev.badgeType || ev.evaluatorKind}</span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">{ev.surface || 'all'}</td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      {ev.syncGatePhase && ev.syncGatePhase !== 'none' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800">
                          <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                          Sync {ev.syncGatePhase.toUpperCase()} Gate
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-600">Async / On-Demand</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                      {Math.round(Number(ev.passRate ?? 1) * 100)}%
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {ev.runCount ?? 0}
                    </td>
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => onToggleEvaluator(ev.id)}
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded border transition ${
                          ev.isActive
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-slate-100 text-slate-500 border-border'
                        }`}
                      >
                        {ev.isActive ? 'Enabled' : 'Paused'}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onTestEvaluator(ev)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-white hover:bg-slate-100 text-[11px] font-medium text-foreground"
                        >
                          <Play className="w-3 h-3 text-primary" />
                          Test
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteEvaluator(ev.id)}
                          title="Remove evaluator"
                          className="p-1 rounded border border-border bg-white hover:bg-red-50 text-muted-foreground hover:text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Filter & Search Bar for 32-Template Gallery */}
      <div className="space-y-4 pt-2 border-t border-border">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold font-heading text-foreground">
              Evaluator Template Gallery (9 Sections · {templates.length} Templates)
            </h3>
            <p className="text-xs text-muted-foreground">
              Select any pre-built institutional rubric or code assertion to inspect, test on a live trace, or activate.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search 32 templates..."
                className="pl-8 pr-3 py-1.5 rounded-md border border-input bg-white text-xs w-48 focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>

            <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md border border-border">
              {['All', 'Thread', 'Run'].map((sc) => (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setScopeFilter(sc)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded transition whitespace-nowrap ${
                    scopeFilter === sc ? 'bg-white text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {sc}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md border border-border">
              {[
                { id: 'All', label: 'All Types' },
                { id: 'LLM-as-a-Judge', label: 'LLM Judge' },
                { id: 'Code', label: 'Code' },
                { id: 'SyncGate', label: 'Sync Gate' },
              ].map((kf) => (
                <button
                  key={kf.id}
                  type="button"
                  onClick={() => setKindFilter(kf.id)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded transition whitespace-nowrap ${
                    kindFilter === kf.id ? 'bg-white text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {kf.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Section Jump Filter */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground flex items-center gap-1 mr-1">
            <SlidersHorizontal className="w-3 h-3" />
            Sections:
          </span>
          {['All', ...EVALUATOR_SECTIONS].map((sec) => (
            <button
              key={sec}
              type="button"
              onClick={() => setActiveSectionFilter(sec)}
              className={`px-2.5 py-1 rounded text-[11px] font-medium transition whitespace-nowrap border ${
                activeSectionFilter === sec
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-white text-slate-600 border-border hover:bg-slate-50'
              }`}
            >
              {sec}
            </button>
          ))}
        </div>

        {/* 9 Sections Grid */}
        {sectionsWithItems.length === 0 ? (
          <div className="border border-border rounded-xl p-8 text-center bg-slate-50/50 text-xs text-muted-foreground">
            No templates matched your active filter. Clear search or switch scope to &ldquo;All&rdquo;.
          </div>
        ) : (
          <div className="space-y-6">
            {sectionsWithItems.map(({ section, items }, sIdx) => (
              <section key={section} className="space-y-2.5">
                <div className="flex items-baseline justify-between border-b border-border pb-1.5">
                  <h4 className="text-sm font-bold font-heading text-foreground">
                    {sIdx + 1}. {section}
                  </h4>
                  <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
                    {items.length} template{items.length === 1 ? '' : 's'}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                  {items.map((tmpl) => {
                    const isConfigured = evaluators.some((e) => e.slug === tmpl.slug && e.isActive);
                    return (
                      <div
                        key={tmpl.slug}
                        className="rounded-lg border border-border bg-white p-4 flex flex-col justify-between gap-3 hover:border-slate-300 transition-colors"
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <h5 className="text-sm font-semibold text-foreground leading-snug">
                              {tmpl.name}
                            </h5>
                            {isConfigured && (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" title="Active in workspace" />
                            )}
                          </div>

                          {/* Clean unboxed typographic metadata (no pill sandwich) */}
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 font-medium">
                            <span>{tmpl.scope}</span>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 text-slate-700">
                              {tmpl.evaluatorKind === 'code' ? (
                                <Code2 className="w-3 h-3 text-slate-500" />
                              ) : (
                                <Sparkles className="w-3 h-3 text-amber-600" />
                              )}
                              {tmpl.badgeType}
                            </span>
                            {tmpl.syncGatePhase !== 'none' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-700 font-semibold">
                                  Sync {tmpl.syncGatePhase.toUpperCase()} Gate
                                </span>
                              </>
                            )}
                          </div>

                          <p className="text-xs text-muted-foreground leading-relaxed">
                            {tmpl.description}
                          </p>
                        </div>

                        <div className="flex items-center justify-between pt-2 border-t border-border/70">
                          <button
                            type="button"
                            onClick={() => onTestEvaluator(tmpl)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 hover:text-primary transition"
                          >
                            <Play className="w-3 h-3" />
                            Test on Trace
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectTemplate(tmpl)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-border bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-foreground transition"
                          >
                            <Plus className="w-3 h-3" />
                            {isConfigured ? 'Customize' : 'Activate'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
