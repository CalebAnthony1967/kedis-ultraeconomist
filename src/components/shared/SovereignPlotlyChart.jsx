import React, { useMemo, useRef, useState } from 'react';
import createPlotlyComponent from 'react-plotly.js/factory';
import Plotly from 'plotly.js-dist-min';
import { Download, FileJson } from 'lucide-react';

function resolveExport(mod) {
  if (mod && typeof mod === 'object' && 'default' in mod) return mod.default;
  return mod;
}

const PlotlyFactory = resolveExport(createPlotlyComponent);
const PlotlyLib = resolveExport(Plotly);
const Plot = typeof PlotlyFactory === 'function' ? PlotlyFactory(PlotlyLib) : null;

const PALETTE = [
  '#0f766e',
  '#1d4ed8',
  '#b45309',
  '#be123c',
  '#4338ca',
  '#15803d',
  '#0369a1',
];

function triggerDownload(href, filename) {
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export default function SovereignPlotlyChart({
  chart = null,
  height = 290,
  title = '',
  className = '',
  showToolbar = true,
}) {
  const containerRef = useRef(null);
  const [chartTypeOverride, setChartTypeOverride] = useState(null);

  const spec = useMemo(() => {
    if (!chart) return null;
    if (Array.isArray(chart.traces) && chart.traces.length > 0) {
      return {
        traces: chart.traces,
        layout: chart.layout || {},
        title: title || chart.title || 'KEDIS Visualization',
        type: chartTypeOverride || chart.type || 'line',
      };
    }

    const rows = Array.isArray(chart.data) ? chart.data : [];
    if (rows.length === 0) return null;

    const xKey = chart.xKey || Object.keys(rows[0])[0] || 'year';
    const xVals = rows.map((r) => r[xKey]);
    const seriesList =
      Array.isArray(chart.series) && chart.series.length > 0
        ? chart.series
        : [chart.yKey || 'value'];
    const activeType = chartTypeOverride || chart.type || 'line';

    let traces = [];
    if (activeType === 'pie') {
      const yKey = seriesList[0] || 'value';
      traces = [
        {
          type: 'pie',
          labels: xVals.map(String),
          values: rows.map((r) => Number(r[yKey] ?? 0)),
          hole: 0.36,
          marker: { colors: PALETTE },
          textinfo: 'label+percent',
        },
      ];
    } else if (activeType === 'choropleth') {
      const yKey = seriesList[0] || 'value';
      traces = [
        {
          type: 'bar',
          orientation: 'h',
          y: xVals.map(String),
          x: rows.map((r) => Number(r[yKey] ?? 0)),
          marker: {
            color: rows.map((r) => Number(r[yKey] ?? 0)),
            colorscale: 'Teal',
          },
          name: yKey,
        },
      ];
    } else if (activeType === 'box') {
      traces = seriesList.map((key, idx) => ({
        type: 'box',
        y: rows.map((r) => (r[key] === null || r[key] === undefined ? null : Number(r[key]))),
        name: key,
        marker: { color: PALETTE[idx % PALETTE.length] },
      }));
    } else if (activeType === 'bar') {
      traces = seriesList.map((key, idx) => ({
        type: 'bar',
        x: xVals,
        y: rows.map((r) => (r[key] === null || r[key] === undefined ? null : Number(r[key]))),
        name: key,
        marker: { color: PALETTE[idx % PALETTE.length] },
      }));
    } else if (activeType === 'scatter') {
      traces = seriesList.map((key, idx) => ({
        type: 'scatter',
        mode: 'markers',
        x: xVals,
        y: rows.map((r) => (r[key] === null || r[key] === undefined ? null : Number(r[key]))),
        name: key,
        marker: { size: 9, color: PALETTE[idx % PALETTE.length] },
      }));
    } else {
      const isArea = activeType === 'area';
      traces = seriesList.map((key, idx) => ({
        type: 'scatter',
        mode: 'lines+markers',
        fill: isArea ? 'tozeroy' : 'none',
        x: xVals,
        y: rows.map((r) => (r[key] === null || r[key] === undefined ? null : Number(r[key]))),
        name: key,
        line: { width: 2.5, color: PALETTE[idx % PALETTE.length] },
        marker: { size: 6, color: PALETTE[idx % PALETTE.length] },
      }));
    }

    return {
      traces,
      layout: {
        autosize: true,
        height,
        margin: { t: 24, r: 20, b: 42, l: activeType === 'choropleth' ? 120 : 52 },
        paper_bgcolor: 'transparent',
        plot_bgcolor: 'transparent',
        font: { family: 'Plus Jakarta Sans, DM Sans, sans-serif', size: 11, color: '#334155' },
        xaxis:
          activeType === 'pie'
            ? undefined
            : {
                gridcolor: '#e2e8f0',
                zerolinecolor: '#cbd5e1',
                automargin: true,
              },
        yaxis:
          activeType === 'pie'
            ? undefined
            : {
                gridcolor: '#e2e8f0',
                zerolinecolor: '#cbd5e1',
                automargin: true,
              },
        legend: { orientation: 'h', y: -0.22, font: { size: 10 } },
        hovermode: 'closest',
        ...(chart.layout || {}),
      },
      title: title || chart.title || 'Visualization',
      type: activeType,
    };
  }, [chart, chartTypeOverride, height, title]);

  const handleDownloadPNG = async () => {
    const plotEl = containerRef.current?.querySelector('.js-plotly-plot');
    if (plotEl && PlotlyLib?.toImage) {
      try {
        const dataUrl = await PlotlyLib.toImage(plotEl, {
          format: 'png',
          width: 1100,
          height: 620,
          scale: 2,
        });
        triggerDownload(dataUrl, `kedis-chart-${Date.now()}.png`);
        return;
      } catch {
        // ignore if canvas fails
      }
    }
  };

  const handleDownloadJSON = () => {
    if (!spec) return;
    const blob = new Blob(
      [JSON.stringify({ title: spec.title, type: spec.type, data: spec.traces, layout: spec.layout }, null, 2)],
      { type: 'application/json' }
    );
    const url = URL.createObjectURL(blob);
    triggerDownload(url, `kedis-chart-spec-${Date.now()}.json`);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!spec || !Plot) {
    return null;
  }

  return (
    <div ref={containerRef} className={`rounded-xl border border-border bg-white p-3.5 ${className}`}>
      {showToolbar && (
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <h4 className="text-xs font-semibold text-foreground truncate max-w-[60%]">{spec.title}</h4>
          <div className="flex items-center gap-2 text-[11px]">
            {Array.isArray(chart?.data) && chart.data.length > 0 && !chart?.traces && (
              <div className="inline-flex items-center rounded-md border border-border bg-slate-50 p-0.5">
                {['line', 'bar', 'area', 'scatter'].map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setChartTypeOverride(mode)}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium capitalize transition-colors whitespace-nowrap shrink-0 ${
                      spec.type === mode
                        ? 'bg-white text-foreground shadow-2xs border border-border/60'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={handleDownloadJSON}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border text-muted-foreground hover:text-foreground hover:bg-slate-50 whitespace-nowrap shrink-0"
              title="Download Plotly JSON spec"
            >
              <FileJson className="w-3 h-3" />
              JSON
            </button>
            <button
              type="button"
              onClick={handleDownloadPNG}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border text-muted-foreground hover:text-foreground hover:bg-slate-50 whitespace-nowrap shrink-0"
              title="Download high-resolution PNG"
            >
              <Download className="w-3 h-3" />
              PNG
            </button>
          </div>
        </div>
      )}

      <div className="w-full" style={{ minHeight: height }}>
        <Plot
          data={spec.traces}
          layout={spec.layout}
          config={{
            responsive: true,
            displaylogo: false,
            modeBarButtonsToRemove: ['lasso2d', 'select2d'],
          }}
          style={{ width: '100%', height: `${height}px` }}
          useResizeHandler
        />
      </div>
    </div>
  );
}
