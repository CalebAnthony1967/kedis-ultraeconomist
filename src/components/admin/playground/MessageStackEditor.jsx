import React, { useState } from 'react';
import {
  GripVertical, Copy, Trash2, Eye, EyeOff, Plus, Wrench, ArrowUp, ArrowDown,
} from 'lucide-react';
import { SIX_ROLES, normalizeRoleName } from '../../../../shared/sovereign/playgroundRunner.js';

const ROLE_STYLES = {
  System: 'text-amber-800 bg-amber-50/70 border-amber-200',
  Human: 'text-emerald-800 bg-emerald-50/70 border-emerald-200',
  AI: 'text-sky-800 bg-sky-50/70 border-sky-200',
  Tool: 'text-violet-800 bg-violet-50/70 border-violet-200',
  Developer: 'text-indigo-800 bg-indigo-50/70 border-indigo-200',
  Placeholder: 'text-slate-700 bg-slate-100 border-slate-300',
};

export default function MessageStackEditor({ messages, onChange }) {
  const [dragIdx, setDragIdx] = useState(null);

  const precedingToolCallIds = messages
    .filter((m) => normalizeRoleName(m.role) === 'AI' && Array.isArray(m.tool_calls))
    .flatMap((m) => m.tool_calls.map((tc) => ({ id: tc.id, name: tc.function?.name || '' })));

  const updateMsg = (idx, patch) => {
    const next = messages.map((m, i) => (i === idx ? { ...m, ...patch } : m));
    onChange(next);
  };

  const handleRoleChange = (idx, newRole) => {
    const cur = messages[idx];
    const base = { ...cur, role: newRole };
    if (newRole === 'AI' && !Array.isArray(base.tool_calls)) base.tool_calls = [];
    if (newRole === 'Tool' && !base.tool_call_id) {
      base.tool_call_id = precedingToolCallIds[0]?.id || 'call_01';
      base.name = base.name || precedingToolCallIds[0]?.name || 'execute_query';
    }
    if (newRole === 'Placeholder') {
      base.variable_name = base.variable_name || 'chat_history';
      base.messages = Array.isArray(base.messages) ? base.messages : [{ role: 'user', content: '' }];
    }
    updateMsg(idx, base);
  };

  const moveMsg = (from, to) => {
    if (to < 0 || to >= messages.length || from === to) return;
    const copy = [...messages];
    const [item] = copy.splice(from, 1);
    copy.splice(to, 0, item);
    onChange(copy);
  };

  const cloneMsg = (idx) => {
    const copy = [...messages];
    const cloned = JSON.parse(JSON.stringify(messages[idx]));
    cloned.id = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    copy.splice(idx + 1, 0, cloned);
    onChange(copy);
  };

  const deleteMsg = (idx) => {
    if (messages.length <= 1) return;
    onChange(messages.filter((_, i) => i !== idx));
  };

  const addMessage = (role = 'Human') => {
    onChange([
      ...messages,
      {
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role,
        muted: false,
        content: role === 'Tool' ? '{\n  "status": "success",\n  "rows": []\n}' : '',
        ...(role === 'AI' ? { tool_calls: [] } : {}),
        ...(role === 'Placeholder' ? { variable_name: 'chat_history', messages: [{ role: 'user', content: '' }] } : {}),
      },
    ]);
  };

  const addToolCallToAI = (idx) => {
    const msg = messages[idx];
    const existing = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const nextCalls = [
      ...existing,
      {
        id: `call_${Date.now().toString(36).slice(-4)}`,
        type: 'function',
        function: {
          name: 'execute_query',
          arguments: '{\n  "sql_query": "SELECT name, year, value FROM indicators LIMIT 10",\n  "admin_tier": "National"\n}',
        },
      },
    ];
    updateMsg(idx, { tool_calls: nextCalls });
  };

  const updateAIToolCall = (msgIdx, tcIdx, field, val) => {
    const msg = messages[msgIdx];
    const nextCalls = (msg.tool_calls || []).map((tc, j) => {
      if (j !== tcIdx) return tc;
      if (field === 'id') return { ...tc, id: val };
      if (field === 'name') return { ...tc, function: { ...(tc.function || {}), name: val } };
      if (field === 'arguments') return { ...tc, function: { ...(tc.function || {}), arguments: val } };
      return tc;
    });
    updateMsg(msgIdx, { tool_calls: nextCalls });
  };

  const removeAIToolCall = (msgIdx, tcIdx) => {
    const msg = messages[msgIdx];
    updateMsg(msgIdx, { tool_calls: (msg.tool_calls || []).filter((_, j) => j !== tcIdx) });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold text-foreground">6-Role Prompt & Trajectory Stack</h3>
        <button
          type="button"
          onClick={() => addMessage('Human')}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-border bg-white hover:bg-slate-50 text-xs font-medium text-foreground whitespace-nowrap shrink-0 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Turn
        </button>
      </div>

      <div className="space-y-2.5">
        {messages.map((msg, idx) => {
          const canonicalRole = normalizeRoleName(msg.role);
          return (
            <div
              key={msg.id || idx}
              draggable
              onDragStart={() => setDragIdx(idx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIdx !== null) moveMsg(dragIdx, idx);
                setDragIdx(null);
              }}
              className={`rounded-lg border border-border bg-white transition-opacity ${
                msg.muted ? 'opacity-50 bg-slate-50' : ''
              }`}
            >
              <div className="px-3 py-2 border-b border-border/70 flex items-center justify-between gap-2 bg-slate-50/70 rounded-t-lg">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="cursor-grab text-muted-foreground hover:text-foreground" title="Drag to reorder">
                    <GripVertical className="w-3.5 h-3.5" />
                  </span>
                  <select
                    value={canonicalRole}
                    onChange={(e) => handleRoleChange(idx, e.target.value)}
                    className={`px-2 py-1 rounded border text-xs font-semibold outline-none ${
                      ROLE_STYLES[canonicalRole] || 'bg-white border-border text-foreground'
                    }`}
                  >
                    {SIX_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  {msg.muted && <span className="text-[11px] text-muted-foreground font-mono">Muted</span>}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => moveMsg(idx, idx - 1)}
                    disabled={idx === 0}
                    className="p-1 rounded hover:bg-slate-200/70 text-muted-foreground disabled:opacity-30"
                    title="Move up"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveMsg(idx, idx + 1)}
                    disabled={idx === messages.length - 1}
                    className="p-1 rounded hover:bg-slate-200/70 text-muted-foreground disabled:opacity-30"
                    title="Move down"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => updateMsg(idx, { muted: !msg.muted })}
                    className="p-1 rounded hover:bg-slate-200/70 text-muted-foreground hover:text-foreground"
                    title={msg.muted ? 'Enable turn' : 'Mute turn for ablation'}
                  >
                    {msg.muted ? <EyeOff className="w-3.5 h-3.5 text-amber-600" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => cloneMsg(idx)}
                    className="p-1 rounded hover:bg-slate-200/70 text-muted-foreground hover:text-foreground"
                    title="Clone turn"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteMsg(idx)}
                    disabled={messages.length <= 1}
                    className="p-1 rounded hover:bg-red-50 text-muted-foreground hover:text-red-600 disabled:opacity-30"
                    title="Delete turn"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="p-3 space-y-2.5">
                {canonicalRole === 'Tool' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-medium text-muted-foreground mb-1">
                        tool_call_id
                      </label>
                      <input
                        type="text"
                        value={msg.tool_call_id || ''}
                        onChange={(e) => updateMsg(idx, { tool_call_id: e.target.value })}
                        placeholder="call_sql_01"
                        className="w-full rounded border border-input px-2.5 py-1 text-xs font-mono bg-background"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-muted-foreground mb-1">
                        Tool Name & Gate Mock
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={msg.name || ''}
                          onChange={(e) => updateMsg(idx, { name: e.target.value })}
                          placeholder="execute_query"
                          className="flex-1 min-w-0 rounded border border-input px-2.5 py-1 text-xs font-mono bg-background"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updateMsg(idx, {
                              content: JSON.stringify(
                                {
                                  status: 'success',
                                  row_count: 12,
                                  denominator: 0,
                                  warning: 'N < 30 and zero denominator — Gate 3 test',
                                },
                                null,
                                2
                              ),
                            })
                          }
                          className="px-2 py-1 rounded border border-border bg-slate-50 hover:bg-slate-100 text-[11px] font-medium whitespace-nowrap"
                          title="Inject Gate 3 Edge Case JSON"
                        >
                          Gate 3 Mock
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {canonicalRole === 'Placeholder' ? (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <label className="text-[11px] font-medium text-muted-foreground whitespace-nowrap">
                        Placeholder variable:
                      </label>
                      <input
                        type="text"
                        value={msg.variable_name || 'chat_history'}
                        onChange={(e) => updateMsg(idx, { variable_name: e.target.value })}
                        className="rounded border border-input px-2 py-1 text-xs font-mono bg-background flex-1"
                      />
                    </div>
                    <div className="space-y-1.5 border-t border-border/60 pt-2">
                      {(msg.messages || []).map((sub, sIdx) => (
                        <div key={sIdx} className="flex gap-1.5 items-start">
                          <select
                            value={sub.role || 'user'}
                            onChange={(e) => {
                              const nextSubs = (msg.messages || []).map((item, j) =>
                                j === sIdx ? { ...item, role: e.target.value } : item
                              );
                              updateMsg(idx, { messages: nextSubs });
                            }}
                            className="rounded border border-input px-2 py-1 text-[11px] bg-slate-50 font-medium"
                          >
                            <option value="user">user</option>
                            <option value="assistant">assistant</option>
                          </select>
                          <input
                            type="text"
                            value={sub.content || ''}
                            onChange={(e) => {
                              const nextSubs = (msg.messages || []).map((item, j) =>
                                j === sIdx ? { ...item, content: e.target.value } : item
                              );
                              updateMsg(idx, { messages: nextSubs });
                            }}
                            placeholder="Historical message content..."
                            className="flex-1 rounded border border-input px-2 py-1 text-xs bg-background"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              updateMsg(idx, { messages: (msg.messages || []).filter((_, j) => j !== sIdx) })
                            }
                            className="p-1 text-muted-foreground hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() =>
                          updateMsg(idx, {
                            messages: [...(msg.messages || []), { role: 'user', content: '' }],
                          })
                        }
                        className="text-[11px] text-primary hover:underline inline-flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" /> Add historical turn
                      </button>
                    </div>
                  </div>
                ) : (
                  <textarea
                    value={msg.content || ''}
                    onChange={(e) => updateMsg(idx, { content: e.target.value })}
                    rows={canonicalRole === 'System' || canonicalRole === 'Developer' ? 5 : 3}
                    placeholder={
                      canonicalRole === 'System'
                        ? 'System persona, guardrails, HITL triggers, and {{variables}}...'
                        : canonicalRole === 'Developer'
                        ? 'Developer policy rules, output schemas, or skill instructions...'
                        : canonicalRole === 'AI'
                        ? 'Optional assistant text response (or attach tool_calls below)...'
                        : 'Enter prompt or JSON return payload (supports {{variable_name}})...'
                    }
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs leading-relaxed font-mono focus:outline-none focus:ring-1 focus:ring-primary resize-y"
                  />
                )}

                {canonicalRole === 'AI' && (
                  <div className="space-y-2 border-t border-border/60 pt-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-muted-foreground flex items-center gap-1">
                        <Wrench className="w-3 h-3" />
                        Structured Tool Calls ({(msg.tool_calls || []).length})
                      </span>
                      <button
                        type="button"
                        onClick={() => addToolCallToAI(idx)}
                        className="text-[11px] text-primary hover:underline inline-flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" /> Inject Tool Call
                      </button>
                    </div>
                    {(msg.tool_calls || []).map((tc, tcIdx) => (
                      <div key={tc.id || tcIdx} className="rounded border border-border bg-slate-50/70 p-2 space-y-1.5">
                        <div className="flex gap-1.5 items-center">
                          <input
                            type="text"
                            value={tc.id || ''}
                            onChange={(e) => updateAIToolCall(idx, tcIdx, 'id', e.target.value)}
                            placeholder="tool_call_id"
                            className="w-28 rounded border border-input px-2 py-1 text-[11px] font-mono bg-white"
                          />
                          <input
                            type="text"
                            value={tc.function?.name || ''}
                            onChange={(e) => updateAIToolCall(idx, tcIdx, 'name', e.target.value)}
                            placeholder="function_name"
                            className="flex-1 rounded border border-input px-2 py-1 text-[11px] font-mono bg-white"
                          />
                          <button
                            type="button"
                            onClick={() => removeAIToolCall(idx, tcIdx)}
                            className="p-1 text-muted-foreground hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <textarea
                          value={tc.function?.arguments || '{}'}
                          onChange={(e) => updateAIToolCall(idx, tcIdx, 'arguments', e.target.value)}
                          rows={3}
                          className="w-full rounded border border-input px-2 py-1.5 text-[11px] font-mono bg-white resize-y"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
