import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLanguage } from '@/lib/i18n';
import {
  RefreshCw,
  Maximize2,
  Minimize2,
  TrendingUp,
  TrendingDown,
  Minus,
  Calendar,
  MapPin,
  Database,
  FileText,
  ArrowRightCircle,
} from 'lucide-react';
import { getIndicatorSeries } from '@/lib/explorerAPI';
import SovereignPlotlyChart from '@/components/shared/SovereignPlotlyChart';

const CHART_TYPES = [
  { value: 'line', label: 'Line' },
  { value: 'bar', label: 'Bar' },
  { value: 'area', label: 'Area' },
  { value: 'scatter', label: 'Scatter' },
  { value: 'box', label: 'Box' },
  { value: 'pie', label: 'Pie' },
];

const HANDOFF_STORAGE_KEY = 'kedis_cross_agent_handoff';

export default function ChartView({
  indicators = [],
  selectedIndicatorId = null,
  onSelectIndicator = () => {},
  threadId = null,
  workingMemory = null,
  citations = [],
  className = '',
  height = 350,
  lang: propLang,
}) {
  const { lang: contextLang } = useLanguage();
  const navigate = useNavigate();
  const lang = propLang || contextLang;

  const [chartType, setChartType] = useState('line');
  const [chartData, setChartData] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const [showFullscreen, setShowFullscreen] = useState(false);
  const [selectedSeries, setSelectedSeries] = useState(null);
  const [showAIInsights, setShowAIInsights] = useState(false);
  const [aiInsights, setAiInsights] = useState([]);

  useEffect(() => {
    if (selectedIndicatorId) {
      loadChartData(selectedIndicatorId);
    } else {
      setChartData([]);
      setAiInsights([]);
    }
  }, [selectedIndicatorId]);

  const loadChartData = async (indicatorId) => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await getIndicatorSeries(indicatorId);
      setChartData(data || []);
      const indicator = indicators.find((ind) => ind.id === indicatorId);
      setSelectedSeries(indicator || null);
      generateAIInsights(data || [], indicator);
    } catch (err) {
      setError(err.message);
      setChartData([]);
    } finally {
      setIsLoading(false);
    }
  };

  const generateAIInsights = (data, indicator) => {
    if (!data || data.length === 0) {
      setAiInsights([]);
      return;
    }

    const insights = [];
    const values = data.map((d) => Number(d.value)).filter((v) => !Number.isNaN(v));

    if (values.length > 1) {
      const first = values[0];
      const last = values[values.length - 1];
      const change = first !== 0 ? ((last - first) / Math.abs(first)) * 100 : 0;
      const direction = change > 0 ? 'increasing' : change < 0 ? 'decreasing' : 'stable';
      insights.push({
        type: 'trend',
        icon:
          change > 0 ? (
            <TrendingUp className="h-4 w-4 text-emerald-600" />
          ) : change < 0 ? (
            <TrendingDown className="h-4 w-4 text-red-600" />
          ) : (
            <Minus className="h-4 w-4 text-muted-foreground" />
          ),
        text: `${indicator?.name || 'Indicator'} is ${direction} by ${Math.abs(change).toFixed(1)}% over observed period`,
      });
    }

    if (values.length > 3) {
      const mean = values.reduce((a, b) => a + b, 0) / values.length;
      const max = Math.max(...values);
      const min = Math.min(...values);
      if (mean !== 0 && (max - min) / Math.abs(mean) > 0.4) {
        const maxIdx = values.indexOf(max);
        const minIdx = values.indexOf(min);
        insights.push({
          type: 'variance',
          icon: <TrendingUp className="h-4 w-4 text-amber-600" />,
          text: `Notable variance: peak of ${max.toFixed(2)} (${data[maxIdx]?.year}) vs low of ${min.toFixed(2)} (${data[minIdx]?.year})`,
        });
      }
    }

    if (data.length > 0) {
      insights.push({
        type: 'coverage',
        icon: <Calendar className="h-4 w-4 text-primary" />,
        text: `${data.length} verified observation points (${data[0]?.year} – ${data[data.length - 1]?.year})`,
      });
    }

    setAiInsights(insights);
  };

  const plotlySpec = useMemo(() => {
    if (!chartData || chartData.length === 0) return null;
    return {
      type: chartType,
      title: selectedSeries?.name || 'Indicator Time Series',
      xKey: 'year',
      yKey: 'value',
      series: ['value'],
      data: chartData.map((d) => ({
        year: d.year,
        value: d.value,
      })),
    };
  }, [chartData, chartType, selectedSeries]);

  const handleDraftPolicyBrief = () => {
    const indName = selectedSeries?.name || 'the active KEDIS indicator series';
    const county = selectedSeries?.county_name || workingMemory?.county_name || 'Kenya';
    const spiTag = selectedSeries?.spi ? ` (${selectedSeries.spi})` : '';
    const prompt = `Draft an institutional KIPPRA policy brief analyzing "${indName}"${spiTag} for ${county}, cross-referenced with Vision 2030 / MTP IV and KIPPRA Public Policy Repository findings.`;

    const mergedCitations = Array.from(
      new Set([
        ...(Array.isArray(citations) ? citations : []),
        ...(Array.isArray(workingMemory?.citations) ? workingMemory.citations : []),
        ...(selectedSeries?.spi
          ? [
              `[SPI: ${selectedSeries.spi} | indicator_id: ${
                selectedSeries.indicator_id || selectedSeries.id || 'N/A'
              } | ${county}]`,
            ]
          : []),
      ])
    ).slice(0, 20);

    const activeIndicatorIds = Array.from(
      new Set([
        ...(Array.isArray(workingMemory?.active_indicator_ids) ? workingMemory.active_indicator_ids : []),
        ...(selectedSeries?.indicator_id || selectedSeries?.id
          ? [selectedSeries.indicator_id || selectedSeries.id]
          : []),
      ])
    );

    const activeArtifacts = Array.from(
      new Set([
        ...(Array.isArray(workingMemory?.active_artifacts) ? workingMemory.active_artifacts : []),
        `${indName} (${chartType} chart)`,
      ])
    );

    const nextWorkingMemory = {
      county_name: selectedSeries?.county_name || workingMemory?.county_name || null,
      entity_level: selectedSeries?.entity_level || workingMemory?.entity_level || null,
      dataset_scope:
        workingMemory?.dataset_scope ||
        (selectedSeries?.county_name ? selectedSeries?.entity_level || 'County' : 'National'),
      active_indicator_ids: activeIndicatorIds,
      active_artifacts: activeArtifacts,
      citations: mergedCitations,
    };

    try {
      sessionStorage.setItem(
        HANDOFF_STORAGE_KEY,
        JSON.stringify({
          sourceSurface: 'data_explorer',
          targetSurface: 'alpha_economist',
          threadId: threadId || null,
          workingMemory: nextWorkingMemory,
          activeArtifacts,
          citations: mergedCitations,
          chartSpec: plotlySpec,
          query: prompt,
          createdAt: Date.now(),
        })
      );
    } catch {
      // ignore storage quota
    }
    navigate('/staff?handoff=1');
  };

  return (
    <div
      className={`
        rounded-xl border border-border bg-card p-4
        ${showFullscreen ? 'fixed inset-4 z-50 shadow-2xl overflow-auto' : ''}
        ${className}
      `}
    >
      {/* Header Controls */}
      <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
        <div className="flex items-center gap-1 rounded-lg border border-border p-0.5 bg-slate-50">
          {CHART_TYPES.map((type) => (
            <button
              key={type.value}
              type="button"
              onClick={() => setChartType(type.value)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                chartType === type.value
                  ? 'bg-white text-foreground shadow-2xs border border-border/60'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {type.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleDraftPolicyBrief}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-primary/30 bg-primary/5 text-primary hover:bg-primary/10 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowRightCircle className="h-3.5 w-3.5" />
            Draft Policy Brief from Chart
          </button>

          <button
            type="button"
            onClick={() => setShowAIInsights(!showAIInsights)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              showAIInsights
                ? 'bg-primary/10 text-primary border border-primary/20'
                : 'border border-border text-muted-foreground hover:text-foreground'
            }`}
          >
            {lang === 'sw' ? 'Uchambuzi' : 'Insights'}
          </button>

          <button
            type="button"
            onClick={() => setShowFullscreen(!showFullscreen)}
            className="p-1.5 rounded-lg border border-border hover:bg-secondary/50 transition-colors"
            title={showFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          >
            {showFullscreen ? (
              <Minimize2 className="h-4 w-4 text-muted-foreground" />
            ) : (
              <Maximize2 className="h-4 w-4 text-muted-foreground" />
            )}
          </button>
        </div>
      </div>

      {/* Insights Panel */}
      {showAIInsights && aiInsights.length > 0 && (
        <div className="mb-4 p-3 rounded-lg bg-slate-50 border border-border space-y-1.5">
          <h4 className="text-xs font-semibold text-foreground">
            {lang === 'sw' ? 'Uchambuzi wa Takwimu' : 'Quantitative Diagnostics'}
          </h4>
          {aiInsights.map((insight, i) => (
            <div key={i} className="flex items-start gap-2 text-xs">
              <span className="shrink-0 mt-0.5">{insight.icon}</span>
              <span className="text-slate-700">{insight.text}</span>
            </div>
          ))}
        </div>
      )}

      {/* Indicator Selector */}
      <div className="mb-4">
        <select
          value={selectedIndicatorId || ''}
          onChange={(e) => onSelectIndicator(e.target.value)}
          className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
        >
          <option value="">
            {lang === 'sw' ? 'Chagua kiashiria...' : 'Select an indicator...'}
          </option>
          {indicators?.map((ind) => (
            <option key={ind.id} value={ind.id}>
              {ind.name} ({ind.year || 'No year'})
            </option>
          ))}
        </select>
      </div>

      {/* Interactive Plotly Viewport */}
      <div className="w-full">
        {isLoading ? (
          <div className="flex items-center justify-center" style={{ height }}>
            <RefreshCw className="h-6 w-6 text-primary animate-spin" />
          </div>
        ) : error ? (
          <div className="flex items-center justify-center text-red-600 text-sm" style={{ height }}>
            {error}
          </div>
        ) : plotlySpec ? (
          <SovereignPlotlyChart
            chart={plotlySpec}
            height={showFullscreen ? Math.max(420, height) : height}
            title={selectedSeries?.name || 'Indicator Series'}
          />
        ) : (
          <div className="flex flex-col items-center justify-center h-64 text-muted-foreground border border-border rounded-xl bg-slate-50/40">
            <RefreshCw className="h-7 w-7 text-muted-foreground/40 mb-2" />
            <p className="text-sm font-medium">{lang === 'sw' ? 'Hakuna data' : 'No data selected'}</p>
            <p className="text-xs opacity-75">
              {lang === 'sw' ? 'Chagua kiashiria ili kuona chati ya Plotly' : 'Select an indicator above to render an interactive Plotly chart'}
            </p>
          </div>
        )}
      </div>

      {/* Unboxed Chart Metadata */}
      {chartData.length > 0 && selectedSeries && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-muted-foreground border-t border-border/60 pt-3 tabular-nums">
          {selectedSeries.source_mcda && (
            <span className="flex items-center gap-1">
              <Database className="h-3 w-3" />
              {selectedSeries.source_mcda}
            </span>
          )}
          {selectedSeries.county_name && (
            <span className="flex items-center gap-1">
              <MapPin className="h-3 w-3" />
              {selectedSeries.county_name}
            </span>
          )}
          {selectedSeries.unit && (
            <span className="flex items-center gap-1">
              <FileText className="h-3 w-3" />
              {selectedSeries.unit}
            </span>
          )}
          <span className="flex items-center gap-1 font-mono">
            <Calendar className="h-3 w-3" />
            {chartData[0]?.year} – {chartData[chartData.length - 1]?.year}
          </span>
          <span className="font-mono">
            {chartData.length} {lang === 'sw' ? 'pointi' : 'observations'}
          </span>
        </div>
      )}
    </div>
  );
}
