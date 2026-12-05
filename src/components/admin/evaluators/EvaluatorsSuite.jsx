import React, { useState, useEffect, useMemo } from 'react';
import { Plus, ShieldCheck, Activity, Workflow, BellRing } from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import EvaluatorGallery from './EvaluatorGallery';
import EvaluatorBuilderModal from './EvaluatorBuilderModal';
import AutomationsManager from './AutomationsManager';
import AlertsManager from './AlertsManager';
import {
  fetchEvaluatorsSuiteState,
  saveLocalSuiteState,
} from '@/lib/ai/evaluatorsClient';

export default function EvaluatorsSuite({
  activeSurface = 'all',
  runs = [],
  scores = [],
}) {
  const { toast } = useToast();
  const [subTab, setSubTab] = useState('evaluators');
  const [suiteState, setSuiteState] = useState({
    sections: [],
    templates: [],
    evaluators: [],
    automations: [],
    alerts: [],
    incidents: [],
    annotationQueue: [],
  });
  const [loading, setLoading] = useState(true);

  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderTemplate, setBuilderTemplate] = useState(null);
  const [builderMode, setBuilderMode] = useState('llm_judge');

  useEffect(() => {
    let cancelled = false;
    fetchEvaluatorsSuiteState().then((data) => {
      if (cancelled) return;
      setSuiteState(data);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const commitState = (updater) => {
    setSuiteState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      saveLocalSuiteState(next);
      return next;
    });
  };

  const pillarStats = useMemo(() => {
    return Object.values(
      (scores || []).reduce((acc, s) => {
        if (!acc[s.pillar_name]) {
          acc[s.pillar_name] = { name: s.pillar_name, total: 0, passed: 0 };
        }
        acc[s.pillar_name].total += 1;
        if (s.passed) acc[s.pillar_name].passed += 1;
        return acc;
      }, {})
    );
  }, [scores]);

  const handleOpenNewEvaluator = () => {
    setBuilderTemplate(null);
    setBuilderMode('llm_judge');
    setBuilderOpen(true);
  };

  const handleOpenDecisionModel = () => {
    setBuilderTemplate(null);
    setBuilderMode('decision_model');
    setBuilderOpen(true);
  };

  const handleSaveEvaluator = (ev) => {
    commitState((prev) => {
      const existsIdx = prev.evaluators.findIndex((x) => x.id === ev.id || x.slug === ev.slug);
      const nextEvaluators =
        existsIdx >= 0
          ? prev.evaluators.map((x, idx) => (idx === existsIdx ? ev : x))
          : [ev, ...prev.evaluators];
      return { ...prev, evaluators: nextEvaluators };
    });
    toast({
      title: `Saved Evaluator: ${ev.name}`,
      description: `Configured as ${ev.badgeType} (${ev.scope}) for ${ev.surface}.`,
    });
  };

  const openIncidentsCount = suiteState.incidents.filter((i) => i.status === 'open').length;

  return (
    <div className="space-y-5">
      {/* Top Bar: Sub-Navigation Tabs + Primary/Secondary CTAs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-border">
          {[
            { id: 'evaluators', label: 'Evaluators', icon: ShieldCheck, count: suiteState.evaluators.length },
            { id: 'automations', label: 'Automations', icon: Workflow, count: suiteState.automations.length },
            { id: 'alerts', label: 'Alerts', icon: BellRing, count: openIncidentsCount > 0 ? openIncidentsCount : suiteState.alerts.length },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold transition whitespace-nowrap ${
                  active ? 'bg-white text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
                <span className="font-mono tabular-nums text-[11px] text-muted-foreground">({tab.count})</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleOpenDecisionModel}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-border bg-white hover:bg-slate-50 text-xs font-semibold text-foreground whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            New Decision Model
          </button>
          <button
            type="button"
            onClick={handleOpenNewEvaluator}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            New Evaluator
          </button>
        </div>
      </div>

      {/* Live Guardrail Rollups from Supabase evaluator_scores */}
      {pillarStats.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {pillarStats.slice(0, 4).map((p) => (
            <div key={p.name} className="rounded-lg border border-border bg-slate-50/70 px-3.5 py-2.5">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground font-mono">
                <span className="truncate">{p.name}</span>
                <Activity className="w-3 h-3 shrink-0" />
              </div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-lg font-bold font-mono tabular-nums text-emerald-700">
                  {Math.round((p.passed / p.total) * 100)}% Pass
                </span>
                <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
                  {p.passed}/{p.total}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {loading ? (
        <div className="p-8 text-center text-xs text-muted-foreground">
          Loading KEDIS Evaluators, Automations &amp; Alerts Suite...
        </div>
      ) : (
        <>
          {subTab === 'evaluators' && (
            <EvaluatorGallery
              templates={suiteState.templates}
              evaluators={suiteState.evaluators}
              activeSurface={activeSurface}
              onSelectTemplate={(tmpl) => {
                setBuilderTemplate(tmpl);
                setBuilderMode(tmpl.evaluatorKind || 'llm_judge');
                setBuilderOpen(true);
              }}
              onTestEvaluator={(tmpl) => {
                setBuilderTemplate(tmpl);
                setBuilderMode(tmpl.evaluatorKind || 'llm_judge');
                setBuilderOpen(true);
              }}
              onToggleEvaluator={(id) =>
                commitState((prev) => ({
                  ...prev,
                  evaluators: prev.evaluators.map((e) => (e.id === id ? { ...e, isActive: !e.isActive } : e)),
                }))
              }
              onDeleteEvaluator={(id) =>
                commitState((prev) => ({
                  ...prev,
                  evaluators: prev.evaluators.filter((e) => e.id !== id),
                }))
              }
            />
          )}

          {subTab === 'automations' && (
            <AutomationsManager
              automations={suiteState.automations}
              evaluators={suiteState.evaluators}
              recentRuns={runs}
              annotationQueue={suiteState.annotationQueue}
              onCreateAutomation={(rule) => {
                commitState((prev) => ({ ...prev, automations: [rule, ...prev.automations] }));
                toast({ title: 'Automation Saved', description: rule.name });
              }}
              onToggleAutomation={(id) =>
                commitState((prev) => ({
                  ...prev,
                  automations: prev.automations.map((a) => (a.id === id ? { ...a, isActive: !a.isActive } : a)),
                }))
              }
              onDeleteAutomation={(id) =>
                commitState((prev) => ({
                  ...prev,
                  automations: prev.automations.filter((a) => a.id !== id),
                }))
              }
              onAppendQueueItems={(items) =>
                commitState((prev) => ({
                  ...prev,
                  annotationQueue: [...items, ...prev.annotationQueue].slice(0, 60),
                }))
              }
              onUpdateQueueStatus={(id, status) =>
                commitState((prev) => ({
                  ...prev,
                  annotationQueue: prev.annotationQueue.map((q) => (q.id === id ? { ...q, status } : q)),
                }))
              }
            />
          )}

          {subTab === 'alerts' && (
            <AlertsManager
              alerts={suiteState.alerts}
              incidents={suiteState.incidents}
              recentRuns={runs}
              recentScores={scores}
              onCreateAlert={(al) => {
                commitState((prev) => ({ ...prev, alerts: [al, ...prev.alerts] }));
                toast({ title: 'Alert Rule Armed', description: al.name });
              }}
              onToggleAlert={(id) =>
                commitState((prev) => ({
                  ...prev,
                  alerts: prev.alerts.map((a) => (a.id === id ? { ...a, isActive: !a.isActive } : a)),
                }))
              }
              onDeleteAlert={(id) =>
                commitState((prev) => ({
                  ...prev,
                  alerts: prev.alerts.filter((a) => a.id !== id),
                }))
              }
              onAddIncidents={(incList) => {
                commitState((prev) => ({ ...prev, incidents: [...incList, ...prev.incidents].slice(0, 60) }));
                toast({
                  title: `${incList.length} Alert Incident(s) Triggered`,
                  description: incList[0]?.message || 'Check Alerts History Log.',
                });
              }}
              onUpdateIncidentStatus={(id, status) =>
                commitState((prev) => ({
                  ...prev,
                  incidents: prev.incidents.map((i) => (i.id === id ? { ...i, status } : i)),
                }))
              }
            />
          )}
        </>
      )}

      <EvaluatorBuilderModal
        isOpen={builderOpen}
        initialTemplate={builderTemplate}
        initialMode={builderMode}
        recentRuns={runs}
        onClose={() => setBuilderOpen(false)}
        onSave={handleSaveEvaluator}
      />
    </div>
  );
}
