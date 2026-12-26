import { ChartLifecycleProvider, type ChartRefreshSignal } from '../charts/chartLifecycle';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import '@/lib/chartjs';
import { Interaction, Tooltip } from 'chart.js';
import type { Chart, ChartData, ChartOptions, InteractionItem, InteractionModeFunction, Plugin, ScriptableContext, TooltipModel, TooltipPositionerFunction } from 'chart.js';
import { Bar, Doughnut, Scatter } from '../charts/UsageChart';
import { ChartSurface, LoadState } from '@/components/ui';
import type { AnalysisCompositionItem, AnalysisCostSummary, AnalysisHeatmapCell, AnalysisLatencyDiagnostics, AnalysisModelEfficiencyItem, AnalysisModelUsagePayload, AnalysisResponse, AnalysisTokenUsageBucket, SubscriptionQuotaAnalysisResponse } from '@/lib/types';
import { calculateDisplayInputTokens, calculateDisplayOutputTokens, formatCompactNumber, formatDurationMs, formatUsd } from '@/utils/usage';
import { buildUsageChartTooltipStyle, getUsageChartTheme, toUsageChartGradientFill as toGradientFill, USAGE_CHART_TOKEN_COLORS as TOKEN_COLORS, type UsageChartGradientColor, type UsageChartTheme } from '@/utils/usage/chartConfig';
import { createCompositionLabelsPlugin } from './compositionLabels';
import { compositionGeometryPlugin } from './compositionGeometry';
import { AnalysisRankingList, getAnalysisRankingColor, useAnalysisHighlight, type AnalysisRankingItem } from './analysisRanking';
import { useTopModelsTooltip } from './topModelsTooltip';
import { formatBucketLabels } from './analysisTimeLabels';
import styles from './AnalysisPanel.module.scss';
import { AnalysisModelSpeedCard } from '../model-speed/AnalysisModelSpeedCard';
import type { ModelSpeedRefreshSignal } from '../model-speed/modelSpeedAnimation';
import { LatencyScatterChart } from '../LatencyScatterChart';
import { SubscriptionQuotaValueCard } from './SubscriptionQuotaValueCard';

interface AnalysisPanelProps {
  analysis: AnalysisResponse | null;
  loading: boolean;
  failed?: boolean;

  latencyDiagnostics?: AnalysisLatencyDiagnostics | null;
  latencyLoading?: boolean;
  latencyError?: string;
  subscriptionQuotas?: SubscriptionQuotaAnalysisResponse | null;
  subscriptionQuotasLoading?: boolean;
  subscriptionQuotasError?: string;
  isDark: boolean;
  isMobile: boolean;
  compositionDimensions?: readonly AnalysisCompositionDimension[];
  modelSpeedPreferenceScope?: string | null;
  modelSpeedQueryKey?: string;
  modelSpeedRefreshSignal?: ModelSpeedRefreshSignal;
  chartRefreshSignal?: ChartRefreshSignal;
  latencyRefreshSignal?: ChartRefreshSignal;
}

export type AnalysisCompositionDimension = 'api_key' | 'model' | 'credentials' | 'ai_provider';

const DEFAULT_COMPOSITION_DIMENSIONS: readonly AnalysisCompositionDimension[] = ['model', 'api_key', 'credentials', 'ai_provider'];
const COMPOSITION_TAB_STORAGE_KEY = 'cli-proxy-usage-analysis-composition-tab-v1';

type ChartRow = {
  label: string;
  input: number;
  output: number;
  rawInput: number;
  rawOutput: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  total: number;
  requests: number;
  cost: number;
  costAvailable: boolean;
};

type ChartTheme = UsageChartTheme;

type LegendItem = {
  label: string;
  color: string;
};

type TopModelViewSeries = AnalysisRankingItem & {
  model: string;
  totalTokens: number[];
};

type TopModelsViewModel = {
  labels: string[];
  series: TopModelViewSeries[];
  bucketTotals: number[];
  rangeTotal: number;
};

type GradientColor = UsageChartGradientColor;

type TokenTooltipDataset = ChartData<'bar', number[], string>['datasets'][number] & {
  tooltipData?: number[];
};
type MixedTokenChartData = ChartData<'bar', Array<number | null>, string>;
type TokenAverageLinePluginOptions = {
  value: number;
  color: string;
};
type TokenChartOptions = ChartOptions<'bar'> & {
  plugins?: ChartOptions<'bar'>['plugins'] & {
    analysisTokenAverageLine?: TokenAverageLinePluginOptions;
  };
};
type FloatingTooltipState = {
  lines: string[];
  x: number;
  y: number;
  placement: 'above' | 'below';
};
type ViewportPoint = {
  x: number;
  y: number;
};
type ChartTooltipPointer = {
  chartX: number;
  chartY: number;
  viewport?: ViewportPoint;
};
type ModelEfficiencyColor = {
  base: string;
  light: string;
  dark: string;
};
declare module 'chart.js' {
  interface TooltipPositionerMap {
    analysisCompositionCursor: TooltipPositionerFunction<'doughnut'>;
  }

  interface InteractionModeMap {
    analysisCompositionArc: InteractionModeFunction;
  }
}

// 对齐 Realtime Token Composition 与本次配色体系，并与同排 Top Models 保持色序呼应；
// 保持独立定义，不影响共用 USAGE_CHART_COMPOSITION_COLORS 的模型速度卡片。
const COMPOSITION_CHART_COLORS: GradientColor[] = [
  { base: '#3b82f6', light: '#93c5fd' },
  { base: '#0d9488', light: '#5eead4' },
  { base: '#8b5cf6', light: '#c4b5fd' },
  { base: '#f59e0b', light: '#fcd34d' },
  { base: '#06b6d4', light: '#67e8f9' },
  { base: '#f43f5e', light: '#fda4af' },
];
const TOP_MODEL_COLORS: GradientColor[] = [
  { base: '#387ff5', light: '#7cb3ff' },
  { base: '#10b981', light: '#6ee7b7' },
  { base: '#8b5cf6', light: '#c4b5fd' },
  { base: '#f59e0b', light: '#fcd34d' },
  { base: '#06b6d4', light: '#67e8f9' },
];
const TOP_MODELS_MIN_SEGMENT_PX = 4;
const TOP_MODELS_SCALE_HEADROOM_RATIO = 1.12;
const MODEL_EFFICIENCY_COLORS: ModelEfficiencyColor[] = [
  { base: '#3b82f6', light: '#93c5fd', dark: '#1d4ed8' },
  { base: '#0d9488', light: '#5eead4', dark: '#0f766e' },
  { base: '#8b5cf6', light: '#c4b5fd', dark: '#6d28d9' },
  { base: '#f59e0b', light: '#fcd34d', dark: '#b45309' },
  { base: '#06b6d4', light: '#67e8f9', dark: '#0e7490' },
  { base: '#f43f5e', light: '#fda4af', dark: '#be123c' },
  { base: '#6366f1', light: '#a5b4fc', dark: '#4338ca' },
  { base: '#10b981', light: '#6ee7b7', dark: '#047857' },
];
const COMPOSITION_DONUT_BORDER_RADIUS = 10;
const COMPOSITION_DONUT_SPACING = 4;
const COMPOSITION_DONUT_HOVER_OFFSET = 10;
const COMPOSITION_TOOLTIP_CARET_PADDING = 18;
const COMPOSITION_TOOLTIP_TITLE_LINE_LENGTH = 28;
const COMPOSITION_TOOLTIP_TITLE_MAX_LINES = 3;
const FULL_CIRCLE = Math.PI * 2;
const HEATMAP_TOOLTIP_MAX_WIDTH = 280;
const HEATMAP_TOOLTIP_VIEWPORT_PADDING = 8;
const HEATMAP_TOOLTIP_CURSOR_OFFSET = 14;
const HEATMAP_KEY_COLUMN_WIDTH = 160;
const HEATMAP_MODEL_COLUMN_MIN_WIDTH = 82;
const HEATMAP_SUMMARY_COLUMN_WIDTH = 88;
const HEATMAP_GRID_GAP = 4;
const HEATMAP_GRID_BASE_MIN_WIDTH = 680;
const MODEL_EFFICIENCY_TOOLTIP_ID = 'analysis-model-efficiency-tooltip';
const MODEL_EFFICIENCY_TOOLTIP_MAX_WIDTH = 320;
const MODEL_EFFICIENCY_TOOLTIP_VIEWPORT_PADDING = 8;
const MODEL_EFFICIENCY_TOOLTIP_CURSOR_OFFSET = 14;
const MODEL_EFFICIENCY_MIN_RADIUS = 5;
const MODEL_EFFICIENCY_MAX_RADIUS = 24;
const MODEL_EFFICIENCY_HOVER_RADIUS_DELTA = 4;
const MODEL_EFFICIENCY_AXIS_PADDING_FACTOR = 2.5;
const EMPTY_COMPOSITION_ITEMS: AnalysisCompositionItem[] = [];
const modelEfficiencyTooltipPointers = new WeakMap<object, ChartTooltipPointer>();
const analysisCompositionCursorPositioner: TooltipPositionerFunction<'doughnut'> = function (_items, eventPosition) {
  if (!eventPosition) return false;
  const x = toFiniteNumber(eventPosition.x);
  const y = toFiniteNumber(eventPosition.y);
  if (x === undefined || y === undefined) return false;
  const chartArea = this.chart.chartArea;
  const chartHeight = this.chart.height;
  const verticalMidpoint = chartArea
    ? (chartArea.top + chartArea.bottom) / 2
    : chartHeight / 2;
  return {
    x,
    y,
    xAlign: 'center',
    yAlign: y <= verticalMidpoint ? 'bottom' : 'top',
  };
};

Tooltip.positioners.analysisCompositionCursor = analysisCompositionCursorPositioner;
type TokenLabels = {
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite: string;
  reasoning: string;
  total: string;
  average: string;
  requests: string;
  cost: string;
};

const drawRequestsLineOnTopPlugin: Plugin<'bar'> = {
  id: 'analysis-requests-line-on-top',
  afterDatasetsDraw: (chart) => {
    chart.data.datasets.forEach((dataset, datasetIndex) => {
      const meta = chart.getDatasetMeta(datasetIndex);
      if (meta.type === 'line' && !meta.hidden) {
        meta.controller.draw();
      }
    });
  },
};

const getTokenAverageLinePluginOptions = (chart: Chart<'bar'>): TokenAverageLinePluginOptions | undefined => {
  const plugins = chart.options.plugins as (ChartOptions<'bar'>['plugins'] & { analysisTokenAverageLine?: TokenAverageLinePluginOptions }) | undefined;
  return plugins?.analysisTokenAverageLine;
};

const drawTokenAverageLinePlugin: Plugin<'bar'> = {
  id: 'analysis-token-average-line',
  afterDatasetsDraw: (chart) => {
    const options = getTokenAverageLinePluginOptions(chart);
    if (!options || !Number.isFinite(options.value)) return;
    const yScale = chart.scales.tokens;
    if (!yScale) return;
    const { ctx, chartArea } = chart;
    if (!chartArea) return;
    const y = yScale.getPixelForValue(options.value);
    if (!Number.isFinite(y) || y < chartArea.top || y > chartArea.bottom) return;

    ctx.save();
    // 平均线是参考基准，覆盖在数据层上方但使用弱色，避免被误读为新的业务趋势。
    ctx.strokeStyle = options.color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(chartArea.left, y);
    ctx.lineTo(chartArea.right, y);
    ctx.stroke();
    ctx.restore();
  },
};

const toFiniteNumber = (value: unknown): number | undefined => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

type DoughnutArcProps = {
  x: number;
  y: number;
  innerRadius: number;
  outerRadius: number;
  startAngle: number;
  endAngle: number;
  circumference: number;
};

type DoughnutArcElement = {
  getProps: (props: Array<keyof DoughnutArcProps>, useFinalPosition?: boolean) => Partial<DoughnutArcProps>;
};

const normalizeRadians = (angle: number): number => ((angle % FULL_CIRCLE) + FULL_CIRCLE) % FULL_CIRCLE;

const isAngleWithinArc = (angle: number, startAngle: number, endAngle: number, circumference: number): boolean => {
  if (Math.abs(circumference) >= FULL_CIRCLE - 0.0001) return true;
  const normalizedAngle = normalizeRadians(angle);
  const normalizedStart = normalizeRadians(startAngle);
  const normalizedEnd = normalizeRadians(endAngle);
  return normalizedStart <= normalizedEnd
    ? normalizedAngle >= normalizedStart && normalizedAngle <= normalizedEnd
    : normalizedAngle >= normalizedStart || normalizedAngle <= normalizedEnd;
};

const getDoughnutArcProps = (element: unknown, useFinalPosition?: boolean): { element: DoughnutArcElement; props: DoughnutArcProps } | undefined => {
  if (!element || typeof element !== 'object') return undefined;
  const candidate = element as Partial<DoughnutArcElement>;
  if (typeof candidate.getProps !== 'function') return undefined;
  const props = candidate.getProps(['x', 'y', 'innerRadius', 'outerRadius', 'startAngle', 'endAngle', 'circumference'], useFinalPosition);
  const x = toFiniteNumber(props.x);
  const y = toFiniteNumber(props.y);
  const innerRadius = toFiniteNumber(props.innerRadius);
  const outerRadius = toFiniteNumber(props.outerRadius);
  const startAngle = toFiniteNumber(props.startAngle);
  const endAngle = toFiniteNumber(props.endAngle);
  const circumference = toFiniteNumber(props.circumference);
  if (
    x === undefined
    || y === undefined
    || innerRadius === undefined
    || outerRadius === undefined
    || startAngle === undefined
    || endAngle === undefined
    || circumference === undefined
  ) {
    return undefined;
  }
  return {
    element: candidate as DoughnutArcElement,
    props: { x, y, innerRadius, outerRadius, startAngle, endAngle, circumference },
  };
};

const isPointerInsidePaintedArc = (item: InteractionItem, event: unknown, useFinalPosition?: boolean): boolean => {
  const pointerX = toFiniteNumber((event as { x?: unknown } | undefined)?.x);
  const pointerY = toFiniteNumber((event as { y?: unknown } | undefined)?.y);
  if (pointerX === undefined || pointerY === undefined) return false;
  const arc = getDoughnutArcProps(item.element, useFinalPosition);
  if (!arc) return false;
  const { props } = arc;
  const deltaX = pointerX - props.x;
  const deltaY = pointerY - props.y;
  const radius = Math.hypot(deltaX, deltaY);
  if (radius < props.innerRadius || radius > props.outerRadius) return false;
  const angle = Math.atan2(deltaY, deltaX);
  return isAngleWithinArc(angle, props.startAngle, props.endAngle, props.circumference);
};

const getFullCircleCompositionItems = (chart: Chart, event: unknown, useFinalPosition?: boolean): InteractionItem[] => {
  const items: InteractionItem[] = [];
  chart.getSortedVisibleDatasetMetas().forEach((meta) => {
    if (meta.type !== 'doughnut') return;
    meta.data.forEach((element, index) => {
      const item = { element, datasetIndex: meta.index, index } as InteractionItem;
      const arc = getDoughnutArcProps(element, useFinalPosition);
      if (!arc || Math.abs(arc.props.circumference) < FULL_CIRCLE - 0.0001) return;
      if (isPointerInsidePaintedArc(item, event, useFinalPosition)) {
        items.push(item);
      }
    });
  });
  return items;
};

const analysisCompositionArcMode: InteractionModeFunction = (chart, event, options, useFinalPosition) => {
  const candidateItems = Interaction.modes.nearest(chart, event, { ...options, axis: 'r', intersect: false }, useFinalPosition);
  if (candidateItems.length > 0) {
    return candidateItems.filter((item) => isPointerInsidePaintedArc(item, event, useFinalPosition));
  }

  // Chart.js 径向 nearest 不把 start/end 归一后相等的 360° 扇区视作 full circle，这里只兜底单扇区候选丢失。
  return getFullCircleCompositionItems(chart, event, useFinalPosition);
};

Interaction.modes.analysisCompositionArc = analysisCompositionArcMode;

const getNativeViewportPoint = (event: unknown): ViewportPoint | undefined => {
  if (!event || typeof event !== 'object') return undefined;
  const native = (event as { native?: unknown }).native;
  if (!native || typeof native !== 'object') return undefined;
  const touchLists = native as {
    touches?: ArrayLike<{ clientX?: unknown; clientY?: unknown }>;
    changedTouches?: ArrayLike<{ clientX?: unknown; clientY?: unknown }>;
  };
  const touch = touchLists.touches?.[0] ?? touchLists.changedTouches?.[0];
  const target = touch ?? native;
  const x = toFiniteNumber((target as { clientX?: unknown }).clientX);
  const y = toFiniteNumber((target as { clientY?: unknown }).clientY);
  return x === undefined || y === undefined ? undefined : { x, y };
};

const getChartTooltipPointer = (event: unknown): ChartTooltipPointer | undefined => {
  if (!event || typeof event !== 'object') return undefined;
  const chartX = toFiniteNumber((event as { x?: unknown }).x);
  const chartY = toFiniteNumber((event as { y?: unknown }).y);
  if (chartX === undefined || chartY === undefined) return undefined;
  return {
    chartX,
    chartY,
    viewport: getNativeViewportPoint(event),
  };
};

const getTooltipViewportAnchor = (
  chart: Chart,
  tooltip: Pick<TooltipModel<'scatter'>, 'caretX' | 'caretY'>,
  pointer: ChartTooltipPointer | undefined,
): ViewportPoint | undefined => {
  if (pointer?.viewport) return pointer.viewport;
  const canvasRect = chart.canvas?.getBoundingClientRect();
  if (!canvasRect) return undefined;
  const anchorX = pointer?.chartX ?? tooltip.caretX ?? canvasRect.width / 2;
  const anchorY = pointer?.chartY ?? tooltip.caretY ?? canvasRect.height / 2;
  return {
    x: canvasRect.left + anchorX,
    y: canvasRect.top + anchorY,
  };
};

const modelEfficiencyTooltipPointerPlugin: Plugin<'scatter'> = {
  id: 'analysis-model-efficiency-tooltip-pointer',
  beforeEvent: (chart, args) => {
    const { event } = args;
    if (event.type === 'mouseout') {
      modelEfficiencyTooltipPointers.delete(chart);
      return;
    }
    const pointer = getChartTooltipPointer(event);
    if (!pointer) return;
    modelEfficiencyTooltipPointers.set(chart, pointer);
  },
};

const getChartTheme = getUsageChartTheme;
const buildAnalysisBarTooltipStyle = buildUsageChartTooltipStyle;

const toNumber = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const getDatasetLabelPrefix = (dataset: unknown): string => {
  const label = dataset && typeof dataset === 'object'
    ? (dataset as { label?: unknown }).label
    : undefined;
  return typeof label === 'string' && label ? `${label}: ` : '';
};

const getTooltipTokenValue = (dataset: unknown, dataIndex: number | undefined, fallback: unknown): number => {
  const tooltipData = dataset && typeof dataset === 'object'
    ? (dataset as { tooltipData?: unknown[] }).tooltipData
    : undefined;
  const tooltipValue = typeof dataIndex === 'number' ? tooltipData?.[dataIndex] : undefined;
  return toNumber(tooltipValue ?? fallback);
};

const formatPercent = (value: number) => `${value.toFixed(2)}%`;

const interpolateColor = (from: [number, number, number], to: [number, number, number], ratio: number) => {
  const clampedRatio = Math.max(0, Math.min(1, ratio));
  return from.map((channel, index) => Math.round(channel + (to[index] - channel) * clampedRatio));
};

const getHeatmapCellColor = (intensity: number, isDark: boolean) => {
  const clampedIntensity = Math.max(0, Math.min(1, intensity));
  const stops: Array<{ at: number; color: [number, number, number] }> = [
    ...(isDark
      ? [
        { at: 0, color: [58, 36, 48] },
        { at: 0.46, color: [122, 47, 59] },
        { at: 1, color: [239, 68, 68] },
      ] satisfies Array<{ at: number; color: [number, number, number] }>
      : [
        { at: 0, color: [255, 247, 237] },
        { at: 0.34, color: [254, 215, 170] },
        { at: 0.67, color: [251, 146, 60] },
        { at: 1, color: [239, 68, 68] },
      ] satisfies Array<{ at: number; color: [number, number, number] }>),
  ];
  const upperIndex = stops.findIndex((stop) => clampedIntensity <= stop.at);
  if (upperIndex <= 0) return `rgb(${stops[0].color.join(', ')})`;
  const lower = stops[upperIndex - 1];
  const upper = stops[upperIndex];
  const ratio = (clampedIntensity - lower.at) / (upper.at - lower.at);
  return `rgb(${interpolateColor(lower.color, upper.color, ratio).join(', ')})`;
};

const getHeatmapCellTextColor = (intensity: number, isDark: boolean) => {
  const clampedIntensity = Math.max(0, Math.min(1, intensity));
  if (!isDark) {
    return clampedIntensity > 0.58 ? '#fff7ed' : '#431407';
  }
  return clampedIntensity > 0.86 ? '#1c1208' : '#fff7ed';
};

const getHeatmapVisualIntensity = (value: number, maxValue: number) => {
  if (value <= 0 || maxValue <= 0) return 0;
  const rawIntensity = value / maxValue;
  return 0.05 + 0.95 * Math.pow(rawIntensity, 0.65);
};

const compareModelNames = (left: string, right: string) => {
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

function buildTopModelsViewModel(
  modelUsage: AnalysisModelUsagePayload | undefined,
  granularity: AnalysisResponse['granularity'],
  timezone: string | undefined,
  composition: AnalysisCompositionItem[],
): TopModelsViewModel {
  const buckets = modelUsage?.buckets ?? [];
  const valuesByModel = new Map<string, number[]>();
  const requestsByModel = new Map<string, number>();
  const detailsByModel = new Map(composition.map((item) => [item.label.trim(), item]));
  for (const source of modelUsage?.series ?? []) {
    const model = String(source.model ?? '').trim();
    if (!model) continue;
    const values = valuesByModel.get(model) ?? Array.from({ length: buckets.length }, () => 0);
    for (let index = 0; index < buckets.length; index += 1) {
      values[index] += Math.max(0, toNumber(source.total_tokens?.[index]));
    }
    valuesByModel.set(model, values);
    requestsByModel.set(model, (requestsByModel.get(model) ?? 0) + (source.requests ?? []).reduce((sum, count) => sum + Math.max(0, toNumber(count)), 0));
  }

  const ranked = Array.from(valuesByModel, ([model, totalTokens]) => ({
    key: model,
    model,
    totalTokens,
    total: totalTokens.reduce((sum, value) => sum + value, 0),
  }))
    .filter((item) => item.total > 0 || (requestsByModel.get(item.model) ?? 0) > 0 || detailsByModel.has(item.model))
    .sort((left, right) => right.total - left.total || compareModelNames(left.model, right.model));
  const rangeTotal = ranked.reduce((sum, item) => sum + item.total, 0);
  const series = ranked.map((item, index) => {
    const details = detailsByModel.get(item.model);
    return {
      ...item,
      label: item.model,
      share: rangeTotal > 0 ? (item.total / rangeTotal) * 100 : 0,
      requests: details ? toNumber(details.requests) : requestsByModel.get(item.model) ?? 0,
      cost: details && details.cost_available !== false ? toNumber(details.cost_usd) : null,
      inputTokens: details ? toNumber(details.input_tokens) : null,
      cacheReadTokens: details ? toNumber(details.cache_read_tokens) : null,
      color: getAnalysisRankingColor(`model:${item.model}`, index, TOP_MODEL_COLORS),
    };
  });

  return {
    labels: formatBucketLabels(buckets, granularity, timezone),
    series,
    bucketTotals: Array.from({ length: buckets.length }, (_, index) =>
      ranked.reduce((sum, item) => sum + item.totalTokens[index], 0)),
    rangeTotal,
  };
}

const getTopModelDatasetColor = (item: TopModelViewSeries, highlightedModel: string | null): GradientColor => {
  if (!highlightedModel || highlightedModel === item.key) return item.color;
  return { base: `${item.color.base}33`, light: `${item.color.light}33` };
};

function buildTopModelsChartData(view: TopModelsViewModel, highlightedModel: string | null): ChartData<'bar', Array<number | null>, string> {
  return {
    labels: view.labels,
    datasets: view.series.map((item) => ({
      label: item.model,
      // 非零小量级只增加像素可见下限；零值保持跳过，坐标轴和 tooltip 仍使用真实 Token。
      data: item.totalTokens.map((value) => value > 0 ? value : null),
      backgroundColor: (context) => toGradientFill(context, getTopModelDatasetColor(item, highlightedModel)),
      hoverBackgroundColor: (context) => toGradientFill(context, getTopModelDatasetColor(item, highlightedModel)),
      borderColor: item.color.base,
      borderWidth: highlightedModel === item.key ? 1.5 : 0,
      borderSkipped: false,
      borderRadius: 3,
      minBarLength: TOP_MODELS_MIN_SEGMENT_PX,
      stack: 'models',
      yAxisID: 'tokens',
      barPercentage: 0.82,
      categoryPercentage: 0.78,
      maxBarThickness: 38,
    })),
  };
}

const buildAnalysisTimeXAxis = (chartTheme: ChartTheme, isMobile: boolean) => ({
  stacked: true,
  grid: { color: chartTheme.grid, drawTicks: false },
  border: { color: chartTheme.axis },
  ticks: {
    color: chartTheme.textSecondary,
    font: { size: 10 },
    maxRotation: isMobile ? 0 : 45,
    autoSkip: true,
    maxTicksLimit: isMobile ? 8 : 12,
  },
});

function buildTopModelsChartOptions({
  chartTheme,
  isMobile,
  bucketTotals,
  totalLabel,
  external,
}: {
  chartTheme: ChartTheme;
  isMobile: boolean;
  bucketTotals: number[];
  totalLabel: string;
  external: (context: { chart: Chart; tooltip: TooltipModel<'bar'> }) => void;
}): ChartOptions<'bar'> {
  const maxBucketTotal = bucketTotals.reduce((maximum, value) => Math.max(maximum, toNumber(value)), 0);
  return {
    responsive: true,
    maintainAspectRatio: false,
    // 触摸拖动留给页面滚动；轻点产生的 click 才打开明细。
    events: ['mousemove', 'mouseout', 'click'],
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        ...buildAnalysisBarTooltipStyle(chartTheme),
        enabled: false,
        external,
        filter: (context) => toNumber(context.parsed.y) > 0,
        // 图表维持全范围稳定色序；tooltip 单独按当前 bucket 用量降序，便于直接比较。
        itemSort: (left, right) => (
          toNumber(right.parsed.y) - toNumber(left.parsed.y)
          || left.datasetIndex - right.datasetIndex
        ),
        callbacks: {
          label: (context) => {
            const value = toNumber(context.parsed.y);
            const bucketTotal = toNumber(bucketTotals[context.dataIndex]);
            const share = bucketTotal > 0 ? (value / bucketTotal) * 100 : 0;
            return `${getDatasetLabelPrefix(context.dataset)}${formatCompactNumber(value)} (${formatPercent(share)})`;
          },
          footer: (items) => {
            const dataIndex = items[0]?.dataIndex ?? -1;
            if (dataIndex < 0) return '';
            return `${totalLabel}: ${formatCompactNumber(toNumber(bucketTotals[dataIndex]))}`;
          },
        },
      },
    },
    scales: {
      x: buildAnalysisTimeXAxis(chartTheme, isMobile),
      tokens: {
        type: 'linear',
        position: 'left',
        stacked: true,
        beginAtZero: true,
        // minBarLength 会扩张极小分段；预留顶部空间，避免扩张后的堆叠段被 chart-area 裁剪。
        bounds: 'data',
        suggestedMax: maxBucketTotal > 0 ? maxBucketTotal * TOP_MODELS_SCALE_HEADROOM_RATIO : undefined,
        grid: { color: chartTheme.grid },
        border: { color: chartTheme.axis },
        ticks: {
          color: chartTheme.textSecondary,
          font: { size: 10 },
          maxTicksLimit: 5,
          callback: (value) => formatCompactNumber(Number(value)),
        },
      },
    },
  };
}

function buildTokenUsageRows(buckets: AnalysisTokenUsageBucket[], granularity: AnalysisResponse['granularity'], timezone?: string): ChartRow[] {
  const labels = formatBucketLabels(buckets.map((bucket) => bucket.bucket), granularity, timezone);
  return buckets.map((bucket, index) => ({
    label: labels[index],
    input: calculateDisplayInputTokens({
      inputTokens: bucket.input_tokens,
      cacheReadTokens: bucket.cache_read_tokens,
      cacheCreationTokens: bucket.cache_creation_tokens,
    }),
    output: calculateDisplayOutputTokens({
      outputTokens: bucket.output_tokens,
      reasoningTokens: bucket.reasoning_tokens,
    }),
    rawInput: toNumber(bucket.input_tokens),
    rawOutput: toNumber(bucket.output_tokens),
    cacheRead: toNumber(bucket.cache_read_tokens),
    cacheWrite: toNumber(bucket.cache_creation_tokens),
    reasoning: toNumber(bucket.reasoning_tokens),
    total: toNumber(bucket.total_tokens),
    requests: toNumber(bucket.requests),
    cost: toNumber(bucket.cost_usd),
    costAvailable: bucket.cost_available !== false,
  }));
}

function calculateAverageTotalTokens(rows: ChartRow[]): number {
  if (rows.length === 0) return 0;
  return rows.reduce((sum, row) => sum + row.total, 0) / rows.length;
}

function calculateAnalysisWindowMinutes(analysis: AnalysisResponse | null): number | null {
  const start = Date.parse(analysis?.range_start ?? '');
  const end = Date.parse(analysis?.range_end ?? '');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return (end - start) / 60_000;
}

function buildTokenLegendItems(labels: TokenLabels, averageTokenTotal: number, averageLineColor: string): LegendItem[] {
  return [
    { label: labels.input, color: TOKEN_COLORS.input.base },
    { label: labels.output, color: TOKEN_COLORS.output.base },
    { label: labels.cacheRead, color: TOKEN_COLORS.cacheRead.base },
    { label: labels.cacheWrite, color: TOKEN_COLORS.cacheWrite.base },
    { label: labels.reasoning, color: TOKEN_COLORS.reasoning.base },
    { label: labels.requests, color: TOKEN_COLORS.requests },
    { label: labels.cost, color: TOKEN_COLORS.cost },
    { label: `${labels.average}: ${formatCompactNumber(averageTokenTotal)}`, color: averageLineColor },
  ];
}

function buildAnalysisTokenChartOptions({ chartTheme, isMobile, totalTokens, totalLabel, averageTokenTotal }: { chartTheme: ChartTheme; isMobile: boolean; totalTokens: number[]; totalLabel: string; averageTokenTotal: number }): TokenChartOptions {
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    datasets: {
      bar: {
        borderWidth: 0,
        borderRadius: 3,
        borderSkipped: false,
        barPercentage: 0.82,
        categoryPercentage: 0.78,
        maxBarThickness: 42,
      },
    },
    plugins: {
      legend: { display: false },
      tooltip: {
        ...buildAnalysisBarTooltipStyle(chartTheme),
        callbacks: {
          label: (context) => {
            const label = getDatasetLabelPrefix(context.dataset);
            const value = getTooltipTokenValue(context.dataset, context.dataIndex, context.parsed.y);
            const axisID = context.dataset && typeof context.dataset === 'object'
              ? (context.dataset as { yAxisID?: unknown }).yAxisID
              : undefined;
            return `${label}${axisID === 'cost' ? formatUsd(value) : formatCompactNumber(value)}`;
          },
          footer: (items) => {
            const dataIndex = items[0]?.dataIndex ?? -1;
            if (dataIndex < 0) return '';
            return `${totalLabel}: ${formatCompactNumber(Number(totalTokens[dataIndex] ?? 0))}`;
          },
        },
      },
      analysisTokenAverageLine: {
        value: averageTokenTotal,
        color: chartTheme.averageLine,
      },
    },
    scales: {
      x: buildAnalysisTimeXAxis(chartTheme, isMobile),
      tokens: {
        type: 'linear',
        position: 'left',
        stacked: true,
        beginAtZero: true,
        grid: { color: chartTheme.grid },
        border: { color: chartTheme.axis },
        ticks: { color: chartTheme.textSecondary, font: { size: 10 }, maxTicksLimit: 5, callback: (value) => formatCompactNumber(Number(value)) },
      },
      requests: {
        type: 'linear',
        position: 'right',
        beginAtZero: true,
        grid: { drawOnChartArea: false },
        border: { color: chartTheme.axis },
        ticks: { color: chartTheme.textSecondary, font: { size: 10 }, maxTicksLimit: 4, callback: (value) => formatCompactNumber(Number(value)) },
      },
      cost: {
        type: 'linear',
        position: 'right',
        beginAtZero: true,
        grid: { drawOnChartArea: false },
        border: { color: chartTheme.axis },
        ticks: { color: chartTheme.textSecondary, font: { size: 10 }, maxTicksLimit: 4, callback: (value) => formatUsd(Number(value)) },
      },
    },
  };
}

function buildAnalysisTokenChartData(rows: ChartRow[], labels: TokenLabels, isDark = false): MixedTokenChartData {
  const tokenColors = TOKEN_COLORS;
  const hoverBorder = isDark ? 'rgba(17, 24, 39, 0.94)' : '#ffffff';
  return {
    labels: rows.map((row) => row.label),
    datasets: [
      { label: labels.input, data: rows.map((row) => row.input), tooltipData: rows.map((row) => row.rawInput), backgroundColor: (context) => toGradientFill(context, tokenColors.input), borderColor: tokenColors.input.base, stack: 'tokens', yAxisID: 'tokens' } as TokenTooltipDataset,
      { label: labels.output, data: rows.map((row) => row.output), tooltipData: rows.map((row) => row.rawOutput), backgroundColor: (context) => toGradientFill(context, tokenColors.output), borderColor: tokenColors.output.base, stack: 'tokens', yAxisID: 'tokens' } as TokenTooltipDataset,
      { label: labels.cacheRead, data: rows.map((row) => row.cacheRead), tooltipData: rows.map((row) => row.cacheRead), backgroundColor: (context) => toGradientFill(context, tokenColors.cacheRead), borderColor: tokenColors.cacheRead.base, stack: 'tokens', yAxisID: 'tokens' } as TokenTooltipDataset,
      { label: labels.cacheWrite, data: rows.map((row) => row.cacheWrite), tooltipData: rows.map((row) => row.cacheWrite), backgroundColor: (context) => toGradientFill(context, tokenColors.cacheWrite), borderColor: tokenColors.cacheWrite.base, stack: 'tokens', yAxisID: 'tokens' } as TokenTooltipDataset,
      { label: labels.reasoning, data: rows.map((row) => row.reasoning), tooltipData: rows.map((row) => row.reasoning), backgroundColor: (context) => toGradientFill(context, tokenColors.reasoning), borderColor: tokenColors.reasoning.base, stack: 'tokens', yAxisID: 'tokens' } as TokenTooltipDataset,
      {
        type: 'line',
        label: labels.requests,
        data: rows.map((row) => row.requests),
        borderColor: tokenColors.requests,
        backgroundColor: tokenColors.requests,
        pointBackgroundColor: tokenColors.requests,
        pointBorderColor: hoverBorder,
        pointHoverBackgroundColor: tokenColors.requests,
        pointHoverBorderColor: hoverBorder,
        pointHoverBorderWidth: 2,
        tension: 0.35,
        borderWidth: 2,
        borderDash: [6, 4],
        pointRadius: 0,
        pointHoverRadius: 4.5,
        yAxisID: 'requests',
      } as unknown as MixedTokenChartData['datasets'][number],
      {
        type: 'line',
        label: labels.cost,
        data: rows.map((row) => row.cost),
        borderColor: tokenColors.cost,
        backgroundColor: tokenColors.cost,
        pointBackgroundColor: tokenColors.cost,
        pointBorderColor: hoverBorder,
        pointBorderWidth: 1.5,
        pointHoverBackgroundColor: tokenColors.cost,
        pointHoverBorderColor: hoverBorder,
        pointHoverBorderWidth: 2,
        tension: 0.35,
        borderWidth: 2,
        pointRadius: 2.5,
        pointHoverRadius: 4.5,
        yAxisID: 'cost',
      } as unknown as MixedTokenChartData['datasets'][number],
    ],
  };
}

function CostHeaderHint({ show, label }: { show: boolean; label: string }) {
  return show ? <small className={styles.costHeaderHint}>{label}</small> : null;
}

function AnalysisCardHeader({
  title,
  showPricingHint,
  hint,
  actions,
}: {
  title: string;
  showPricingHint: boolean;
  hint: string;
  actions?: ReactNode;
}) {
  return (
    <div className={`${styles.cardHeader} keeper-card-heading`}>
      <div className={`${styles.cardTitleLine} keeper-card-title-track${actions ? ` ${styles.cardTitleLineWithActions}` : ''}`}>
        <h2 className="keeper-card-title">{title}</h2>
        {actions}
        <CostHeaderHint show={showPricingHint} label={hint} />
      </div>
    </div>
  );
}

function buildCompositionChartData(items: AnalysisRankingItem[], highlighted: string | null): ChartData<'doughnut', number[], string> {
  return {
    labels: items.map((item) => item.label),
    datasets: [{
      data: items.map((item) => item.total),
      backgroundColor: (context) => {
        const item = items[context.dataIndex];
        const color = highlighted && highlighted !== item.key
          ? { base: `${item.color.base}33`, light: `${item.color.light}33` } : item.color;
        return toGradientFill(context, color);
      },
      borderColor: 'transparent',
      borderWidth: 0,
      borderRadius: COMPOSITION_DONUT_BORDER_RADIUS,
      offset: items.map((item) => item.key === highlighted ? 8 : 0),
      hoverOffset: COMPOSITION_DONUT_HOVER_OFFSET,
    }],
  };
}

type CompositionTooltipLabels = {
  totalTokens: string;
};

const toTruncatedTooltipTitleLine = (line: string): string => {
  const suffixLength = 3;
  const maxContentLength = COMPOSITION_TOOLTIP_TITLE_LINE_LENGTH - suffixLength;
  return `${line.slice(0, maxContentLength)}...`;
};

const wrapCompositionTooltipTitle = (label: unknown): string[] => {
  const normalized = String(label ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const lines: string[] = [];
  let remaining = normalized;

  while (remaining.length > 0) {
    if (remaining.length <= COMPOSITION_TOOLTIP_TITLE_LINE_LENGTH) {
      lines.push(remaining);
      break;
    }
    const naturalBreak = remaining.lastIndexOf(' ', COMPOSITION_TOOLTIP_TITLE_LINE_LENGTH);
    const breakIndex = naturalBreak > 0 ? naturalBreak : COMPOSITION_TOOLTIP_TITLE_LINE_LENGTH;
    lines.push(remaining.slice(0, breakIndex).trim());
    remaining = remaining.slice(breakIndex).trimStart();
  }

  if (lines.length <= COMPOSITION_TOOLTIP_TITLE_MAX_LINES) return lines;
  const visibleLines = lines.slice(0, COMPOSITION_TOOLTIP_TITLE_MAX_LINES);
  visibleLines[COMPOSITION_TOOLTIP_TITLE_MAX_LINES - 1] = toTruncatedTooltipTitleLine(visibleLines[COMPOSITION_TOOLTIP_TITLE_MAX_LINES - 1]);
  return visibleLines;
};

function buildCompositionChartOptions(chartTheme: ChartTheme, labels: CompositionTooltipLabels): ChartOptions<'doughnut'> {
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'analysisCompositionArc', intersect: false, axis: 'r' },
    hover: { mode: 'analysisCompositionArc', intersect: false, axis: 'r' },
    layout: {
      padding: ({ chart }) => ({
        top: 20,
        bottom: 20,
        left: Math.min(130, chart.width * 0.27),
        right: Math.min(130, chart.width * 0.27),
      }),
    },
    cutout: '58%',
    spacing: COMPOSITION_DONUT_SPACING,
    plugins: {
      legend: { display: false },
      tooltip: {
        ...buildUsageChartTooltipStyle(chartTheme),
        enabled: true,
        mode: 'analysisCompositionArc',
        intersect: false,
        axis: 'r',
        position: 'analysisCompositionCursor',
        caretPadding: COMPOSITION_TOOLTIP_CARET_PADDING,
        cornerRadius: 8,
        callbacks: {
          title: (context) => wrapCompositionTooltipTitle(context[0]?.label),
          label: (context) => `${labels.totalTokens}: ${formatCompactNumber(Number(context.parsed ?? 0))}`,
        },
      },
    },
  };
}

// 总费用读取接口已存汇总；每百万 Token 成本沿用当前图表的 Token 分母，不重新匹配单价。
function TokenUsageChart({ rows, summary, loading, isDark, isMobile }: { rows: ChartRow[]; summary: AnalysisCostSummary | undefined; loading: boolean; isDark: boolean; isMobile: boolean }) {
  const { t } = useTranslation();
  const tokenLabels = useMemo(() => ({
    input: t('usage_stats.input_tokens'),
    output: t('usage_stats.output_tokens'),
    cacheRead: t('usage_stats.cache_read_tokens'),
    cacheWrite: t('usage_stats.cache_creation_tokens'),
    reasoning: t('usage_stats.reasoning_tokens'),
    total: t('usage_stats.total_tokens'),
    average: t('usage_stats.analysis_token_average'),
    requests: t('usage_stats.requests_count'),
    cost: t('usage_stats.total_cost'),
  }), [t]);
  const chartTheme = useMemo(() => getChartTheme(isDark), [isDark]);
  const averageTokenTotal = useMemo(() => calculateAverageTotalTokens(rows), [rows]);
  const chartData = useMemo(() => buildAnalysisTokenChartData(rows, tokenLabels, isDark), [isDark, rows, tokenLabels]);
  const chartOptions = useMemo(() => buildAnalysisTokenChartOptions({
    chartTheme,
    isMobile,
    totalTokens: rows.map((row) => row.total),
    totalLabel: tokenLabels.total,
    averageTokenTotal,
  }), [averageTokenTotal, chartTheme, isMobile, rows, tokenLabels.total]);
  const legendItems = useMemo(() => buildTokenLegendItems(tokenLabels, averageTokenTotal, chartTheme.averageLine), [averageTokenTotal, chartTheme.averageLine, tokenLabels]);
  const hasUnavailableCost = summary?.cost_available === false || rows.some((row) => !row.costAvailable);
  const totalTokens = rows.reduce((sum, row) => sum + row.total, 0);
  const totalCost = toNumber(summary?.total_cost_usd);
  return (
    <section className={`${styles.analysisCard} ${styles.enterStep0} keeper-card-surface`}>
      <AnalysisCardHeader
        title={t('usage_stats.analysis_token_usage_title')}
        showPricingHint={hasUnavailableCost}
        hint={t('usage_stats.cost_need_price')}
      />
      {!loading && (rows.length > 0 || totalCost > 0) && (
        <dl className={styles.analysisSummary}>
          <div>
            <dt>{t('usage_stats.total_tokens')}</dt>
            <dd>{formatCompactNumber(totalTokens)}</dd>
          </div>
          <div>
            <dt>{t('usage_stats.total_cost')}</dt>
            <dd>{formatUsd(totalCost)}</dd>
          </div>
          <div>
            <dt>{t('usage_stats.analysis_cost_per_million_tokens')}</dt>
            <dd title={t('usage_stats.analysis_blended_rate')}>{formatUsd(getCostRatePerMillion(totalCost, totalTokens))}</dd>
          </div>
        </dl>
      )}
      {loading ? (
        <LoadState className={styles.emptyState} />
      ) : rows.length === 0 ? (
        <div className={styles.emptyState}>{t('usage_stats.no_data')}</div>
      ) : (
        <ChartSurface className={styles.analysisChartSurface}>
          <div className={styles.analysisChartLegend} aria-label="Token chart legend">
            {legendItems.map((item) => (
              <div key={item.label} className={styles.analysisLegendItem} title={item.label}>
                <span className={styles.analysisLegendDot} style={{ backgroundColor: item.color }} />
                <span className={styles.analysisLegendLabel}>{item.label}</span>
              </div>
            ))}
          </div>
          <div className={styles.tokenChartFrame}>
            <Bar data={chartData} options={chartOptions} plugins={[drawRequestsLineOnTopPlugin, drawTokenAverageLinePlugin]} />
          </div>
        </ChartSurface>
      )}
    </section>
  );
}

function TopModelsCard({ modelUsage, composition, granularity, timezone, loading, isDark, isMobile, windowMinutes }: {
  modelUsage: AnalysisModelUsagePayload | undefined;
  composition: AnalysisCompositionItem[];
  granularity: AnalysisResponse['granularity'];
  timezone: string | undefined;
  loading: boolean;
  isDark: boolean;
  isMobile: boolean;
  windowMinutes: number | null;
}) {
  const { t } = useTranslation();
  const highlight = useAnalysisHighlight('models');
  const chartTheme = useMemo(() => getChartTheme(isDark), [isDark]);
  const view = useMemo(() => buildTopModelsViewModel(modelUsage, granularity, timezone, composition), [composition, granularity, modelUsage, timezone]);
  const activeHighlightedModel = view.series.some((item) => item.key === highlight.active) ? highlight.active : null;
  const chartData = useMemo(() => buildTopModelsChartData(view, activeHighlightedModel), [activeHighlightedModel, view]);
  const { external, onPointerDown, onPointerMove, tooltip } = useTopModelsTooltip(chartData, !loading, isMobile, chartTheme);
  const chartOptions = useMemo(() => buildTopModelsChartOptions({
    chartTheme, isMobile, bucketTotals: view.bucketTotals, totalLabel: t('usage_stats.total_tokens'), external,
  }), [chartTheme, external, isMobile, t, view.bucketTotals]);

  return (
    <section className={`${styles.analysisCard} ${styles.pairedChartCard} keeper-card-surface`}>
      <AnalysisCardHeader title={t('usage_stats.analysis_top_models_title')} showPricingHint={false} hint="" />
      {loading ? <LoadState className={styles.emptyState} /> : view.series.length === 0 ? <div className={styles.emptyState}>{t('usage_stats.no_data')}</div> : (
        <>
          <ChartSurface className={styles.analysisChartSurface}>
            <div className={styles.pairedChartFrame} role="img" onPointerDown={onPointerDown} onPointerMove={onPointerMove} aria-label={`${t('usage_stats.analysis_top_models_chart_aria')}: ${formatCompactNumber(view.rangeTotal)}`}>
              <Bar data={chartData} options={chartOptions} />
            </div>
          </ChartSurface>
          <AnalysisRankingList items={view.series} label={t('usage_stats.analysis_top_models_ranking_aria')} windowMinutes={windowMinutes} highlight={highlight} />
          {tooltip}
        </>
      )}
    </section>
  );
}

const emptyLatencyDiagnostics = (): AnalysisLatencyDiagnostics => ({
  points: [],
  density: [],
  total_points: 0,
  sampled: false,
  p95_ttft_ms: 0,
  p95_latency_ms: 0,
  max_ttft_ms: 0,
  max_latency_ms: 0,
});

function LatencyDiagnosticsCard({ diagnostics, loading, error, isDark, isMobile }: { diagnostics: AnalysisLatencyDiagnostics | null | undefined; loading: boolean; error: string; isDark: boolean; isMobile: boolean }) {
  const { t } = useTranslation();
  const safeDiagnostics = diagnostics ?? emptyLatencyDiagnostics();
  const labels = useMemo(() => ({
    ttft: t('usage_stats.ttft'),
    latency: t('usage_stats.latency'),
    p95TTFT: t('usage_stats.analysis_latency_p95_ttft'),
    p95Latency: t('usage_stats.analysis_latency_p95_latency'),
    samples: t('usage_stats.analysis_latency_samples'),
  }), [t]);
  const unsupported = safeDiagnostics.supported === false;
  const hasData = toNumber(safeDiagnostics.total_points) > 0 && safeDiagnostics.points.length > 0;
  return (
    <section className={`${styles.analysisCard} ${styles.enterStep2} keeper-card-surface`}>
      <AnalysisCardHeader
        title={t('usage_stats.analysis_latency_title')}
        showPricingHint={false}
        hint=""
      />
      {error && hasData && <div role="status">{error}</div>}
      {loading && !diagnostics ? (
        <div className={styles.emptyState}>{t('common.loading')}</div>
      ) : error && !hasData ? (
        <div className={styles.emptyState}>{error}</div>
      ) : unsupported ? (
        <div className={styles.emptyState}>{t('usage_stats.analysis_latency_recent_range_only')}</div>
      ) : !hasData ? (
        <div className={styles.emptyState}>{t('usage_stats.no_data')}</div>
      ) : (
        <>
          <dl className={styles.analysisSummary}>
            <div>
              <dt>{t('usage_stats.analysis_latency_p95_ttft')}</dt>
              <dd>{formatDurationMs(safeDiagnostics.p95_ttft_ms)}</dd>
            </div>
            <div>
              <dt>{t('usage_stats.analysis_latency_p95_latency')}</dt>
              <dd>{formatDurationMs(safeDiagnostics.p95_latency_ms)}</dd>
            </div>
            <div>
              <dt>{t('usage_stats.analysis_latency_samples_count')}</dt>
              <dd>{formatCompactNumber(safeDiagnostics.total_points)}</dd>
            </div>
          </dl>
          <div className={styles.analysisChartSurface}>
            <div className={styles.latencyChartFrame}>
              <LatencyScatterChart diagnostics={safeDiagnostics} isDark={isDark} isMobile={isMobile} labels={labels} />
            </div>
          </div>
        </>
      )}
    </section>
  );
}

type CompositionTab = {
  id: AnalysisCompositionDimension;
  label: string;
  items: AnalysisCompositionItem[];
};

function CompositionPanel({ tabs, loading, isDark, windowMinutes }: { tabs: CompositionTab[]; loading: boolean; isDark: boolean; windowMinutes: number | null }) {
  const { t } = useTranslation();
  const [preferredTabId, setPreferredTabId] = useState(() => {
    if (tabs.length < 2) return null;
    try { return window.localStorage.getItem(COMPOSITION_TAB_STORAGE_KEY); }
    catch { return null; }
  });
  const activeTab = tabs.find((tab) => tab.id === preferredTabId) ?? tabs[0];
  const selectTab = (id: AnalysisCompositionDimension) => {
    // 仅显示模型的 Key 访客视图不应覆盖管理员的选择。
    if (tabs.length < 2) return;
    setPreferredTabId(id);
    try { window.localStorage.setItem(COMPOSITION_TAB_STORAGE_KEY, id); }
    catch { /* 浏览器存储受限时仍允许本次切换。 */ }
  };
  const items = activeTab?.items ?? EMPTY_COMPOSITION_ITEMS;
  const highlight = useAnalysisHighlight(activeTab?.id ?? 'empty');
  const rankingItems = useMemo<AnalysisRankingItem[]>(() => items.map((item, index) => ({
    key: item.key, label: item.label, total: toNumber(item.total_tokens), share: toNumber(item.percent),
    requests: toNumber(item.requests), cost: item.cost_available === false ? null : toNumber(item.cost_usd),
    inputTokens: toNumber(item.input_tokens), cacheReadTokens: toNumber(item.cache_read_tokens),
    color: getAnalysisRankingColor(`${activeTab?.id}:${item.key}`, index, COMPOSITION_CHART_COLORS),
  })), [activeTab?.id, items]);
  const highlighted = rankingItems.find((item) => item.key === highlight.active);
  const chartTheme = useMemo(() => getChartTheme(isDark), [isDark]);
  const tooltipLabels = useMemo(() => ({ totalTokens: t('usage_stats.total_tokens') }), [t]);
  const chartData = useMemo(() => buildCompositionChartData(rankingItems, highlighted?.key ?? null), [rankingItems, highlighted?.key]);
  const chartOptions = useMemo(() => buildCompositionChartOptions(chartTheme, tooltipLabels), [chartTheme, tooltipLabels]);
  const chartLabels = useMemo(() => items.map((item) => ({ name: item.label, share: formatPercent(toNumber(item.percent)) })), [items]);
  const labelsPlugin = useMemo(() => createCompositionLabelsPlugin(chartLabels, chartTheme.textPrimary), [chartLabels, chartTheme.textPrimary]);
  // 已安装插件读取最新标签与主题，自动刷新不再靠 key 卸载整张环图。
  const liveLabelsPlugin = useRef(labelsPlugin);
  useLayoutEffect(() => { liveLabelsPlugin.current = labelsPlugin; }, [labelsPlugin]);
  const stableLabelsPlugin = useMemo<Plugin<'doughnut'>>(() => ({
    id: 'analysis-composition-labels',
    afterDatasetsDraw: (...args) => liveLabelsPlugin.current.afterDatasetsDraw?.(...args),
  }), []);
  const liveDimension = useRef(activeTab?.id);
  useLayoutEffect(() => { liveDimension.current = activeTab?.id; }, [activeTab?.id]);
  const interactionState = useRef({ dimension: activeTab?.id, ignoreReplay: false });
  const interactionPlugin = useMemo<Plugin<'doughnut'>>(() => {
    return {
      id: 'analysis-composition-interaction',
      beforeUpdate: chart => {
        if (interactionState.current.dimension === liveDimension.current) return;
        interactionState.current.dimension = liveDimension.current;
        interactionState.current.ignoreReplay = true;
        chart.setActiveElements([]);
        chart.tooltip?.setActiveElements([], { x: 0, y: 0 });
      },
      // 新维度必须等待真实交互，不能重放旧维度留下的指针位置。
      beforeEvent: (_chart, args) => {
        if (args.replay && interactionState.current.ignoreReplay) return false;
        if (!args.replay) interactionState.current.ignoreReplay = false;
      },
    };
  }, []);
  const hasUnavailableCost = items.some((item) => item.cost_available === false);
  return (
    <section className={`${styles.analysisCard} ${styles.pairedChartCard} keeper-card-surface`}>
      <AnalysisCardHeader
        title={t('usage_stats.analysis_composition_title')}
        showPricingHint={hasUnavailableCost}
        hint={t('usage_stats.cost_need_price')}
        actions={(
          <div className={styles.compositionTabs} role="tablist" aria-label={t('usage_stats.analysis_composition_title')}>
            {tabs.map((tab) => (
              <button key={tab.id} type="button" role="tab" aria-selected={tab.id === activeTab?.id}
                className={`${styles.compositionTab} ${tab.id === activeTab?.id ? styles.compositionTabActive : ''}`}
                onClick={() => selectTab(tab.id)}>{tab.label}</button>
            ))}
          </div>
        )}
      />
      {loading ? <LoadState className={styles.emptyState} /> : items.length === 0 ? <div className={styles.emptyState}>{t('usage_stats.no_data')}</div> : (
        <>
          <ChartSurface className={styles.analysisChartSurface}>
            <div className={`${styles.pairedChartFrame} ${styles.donutCanvasBox}`} role="img"
              aria-label={`${activeTab.label}: ${items.map((item) => `${item.label} ${formatPercent(toNumber(item.percent))}`).join(', ')}`}>
              <Doughnut data={chartData} options={chartOptions} plugins={[compositionGeometryPlugin, stableLabelsPlugin, interactionPlugin]} />
            </div>
          </ChartSurface>
          <AnalysisRankingList key={activeTab.id} items={rankingItems} label={t('usage_stats.analysis_composition_title')} windowMinutes={windowMinutes} highlight={highlight} />
        </>
      )}
    </section>
  );
}

function getCostRatePerMillion(cost: number, tokens: number) {
  return tokens > 0 ? (cost / tokens) * 1_000_000 : 0;
}

type EfficiencyPoint = {
  x: number;
  y: number;
  model: string;
  requests: number;
  cost: number;
  totalTokens: number;
  cacheReadRate: number;
};

const getEfficiencyPalette = (index: number) => {
  return MODEL_EFFICIENCY_COLORS[index % MODEL_EFFICIENCY_COLORS.length];
};

const getEfficiencyColor = (index: number) => getEfficiencyPalette(index).base;

const buildModelEfficiencyRadii = (values: number[]) => {
  const positiveValues = values.filter((value) => Number.isFinite(value) && value > 0);
  if (positiveValues.length === 0) {
    return values.map(() => MODEL_EFFICIENCY_MIN_RADIUS);
  }
  const maxValue = Math.max(...positiveValues);
  const minArea = MODEL_EFFICIENCY_MIN_RADIUS ** 2;
  const maxArea = MODEL_EFFICIENCY_MAX_RADIUS ** 2;
  const areaRange = Math.max(maxArea - minArea, Number.EPSILON);

  // 面积按 Token 数线性增长，半径取平方根，既保留数量比例又让长尾模型保持可见。
  return values.map((value) => {
    if (!Number.isFinite(value) || value <= 0) return MODEL_EFFICIENCY_MIN_RADIUS;
    const normalized = Math.max(0, Math.min(1, value / maxValue));
    const radius = Math.sqrt(minArea + normalized * areaRange);
    return Number(radius.toFixed(2));
  });
};

const getLogScaleBounds = (values: number[]) => {
  const positiveValues = values.filter((value) => Number.isFinite(value) && value > 0);
  if (positiveValues.length === 0) return {};
  const minValue = Math.min(...positiveValues);
  const maxValue = Math.max(...positiveValues);
  return {
    min: Math.max(minValue / MODEL_EFFICIENCY_AXIS_PADDING_FACTOR, Number.EPSILON),
    max: maxValue * MODEL_EFFICIENCY_AXIS_PADDING_FACTOR,
  };
};

type ModelEfficiencyPointContext = ScriptableContext<'line'> & {
  element?: {
    x?: number;
    y?: number;
    options?: {
      radius?: number;
    };
  };
};

const getEfficiencyPointFill = (context: ModelEfficiencyPointContext) => {
  const palette = getEfficiencyPalette(context.dataIndex ?? 0);
  const { ctx } = context.chart;
  const x = context.element?.x;
  const y = context.element?.y;
  if (typeof x !== 'number' || typeof y !== 'number') {
    return palette.base;
  }
  const radius = typeof context.element?.options?.radius === 'number' ? context.element.options.radius : 12;
  const gradient = ctx.createLinearGradient(x - radius, y, x + radius, y);
  gradient.addColorStop(0, palette.light);
  gradient.addColorStop(1, palette.base);
  return gradient;
};

const getModelEfficiencyRate = (row: AnalysisModelEfficiencyItem) => {
  return getCostRatePerMillion(toNumber(row.cost_usd), toNumber(row.total_tokens));
};

type ModelEfficiencyTooltipLabels = {
  totalTokens: string;
  costPerMillion: string;
  requests: string;
};

function getModelEfficiencyTooltipElement() {
  let tooltipEl = document.getElementById(MODEL_EFFICIENCY_TOOLTIP_ID) as HTMLDivElement | null;
  if (tooltipEl) return tooltipEl;
  tooltipEl = document.createElement('div');
  tooltipEl.id = MODEL_EFFICIENCY_TOOLTIP_ID;
  tooltipEl.className = styles.modelEfficiencyFloatingTooltip;
  document.body.appendChild(tooltipEl);
  return tooltipEl;
}

function removeModelEfficiencyTooltip() {
  document.getElementById(MODEL_EFFICIENCY_TOOLTIP_ID)?.remove();
}

function appendModelEfficiencyTooltipMetric(group: HTMLDivElement, label: string, value: string) {
  const metric = document.createElement('div');
  metric.className = styles.modelEfficiencyTooltipMetric;
  metric.textContent = `${label}: ${value}`;
  group.appendChild(metric);
}

function createModelEfficiencyTooltipHandler({
  rows,
  labels,
}: {
  rows: AnalysisModelEfficiencyItem[];
  labels: ModelEfficiencyTooltipLabels;
}): (args: { chart: Chart; tooltip: TooltipModel<'scatter'> }) => void {
  return ({ chart, tooltip }) => {
    if (typeof document === 'undefined') return;
    const tooltipEl = getModelEfficiencyTooltipElement();
    if (tooltip.opacity === 0) {
      tooltipEl.style.opacity = '0';
      return;
    }

    tooltipEl.replaceChildren();
    const renderedIndexes = new Set<number>();
    for (const dataPoint of tooltip.dataPoints ?? []) {
      if (renderedIndexes.has(dataPoint.dataIndex)) continue;
      renderedIndexes.add(dataPoint.dataIndex);
      const row = rows[dataPoint.dataIndex];
      if (!row) continue;

      const group = document.createElement('div');
      group.className = styles.modelEfficiencyTooltipGroup;

      const header = document.createElement('div');
      header.className = styles.modelEfficiencyTooltipHeader;
      const dot = document.createElement('span');
      dot.className = styles.modelEfficiencyTooltipDot;
      const dotColor = getEfficiencyColor(dataPoint.dataIndex);
      dot.style.background = dotColor;
      dot.style.color = dotColor;
      header.appendChild(dot);
      const name = document.createElement('strong');
      name.textContent = row.model;
      header.appendChild(name);
      group.appendChild(header);

      appendModelEfficiencyTooltipMetric(group, labels.totalTokens, formatCompactNumber(toNumber(row.total_tokens)));
      appendModelEfficiencyTooltipMetric(group, labels.costPerMillion, formatUsd(getModelEfficiencyRate(row)));
      appendModelEfficiencyTooltipMetric(group, labels.requests, formatCompactNumber(toNumber(row.requests)));
      tooltipEl.appendChild(group);
    }

    const viewportWidth = typeof window === 'undefined' ? 1024 : window.innerWidth;
    const viewportHeight = typeof window === 'undefined' ? 768 : window.innerHeight;
    const maxWidth = Math.min(MODEL_EFFICIENCY_TOOLTIP_MAX_WIDTH, viewportWidth - MODEL_EFFICIENCY_TOOLTIP_VIEWPORT_PADDING * 2);
    tooltipEl.style.opacity = '1';
    tooltipEl.style.maxWidth = `${maxWidth}px`;
    const anchor = getTooltipViewportAnchor(chart, tooltip, modelEfficiencyTooltipPointers.get(chart));
    if (!anchor) {
      tooltipEl.style.opacity = '0';
      return;
    }
    const tooltipWidth = tooltipEl.offsetWidth || MODEL_EFFICIENCY_TOOLTIP_MAX_WIDTH;
    const tooltipHeight = tooltipEl.offsetHeight || 160;
    const rawLeft = anchor.x + MODEL_EFFICIENCY_TOOLTIP_CURSOR_OFFSET;
    const left = Math.max(MODEL_EFFICIENCY_TOOLTIP_VIEWPORT_PADDING, Math.min(rawLeft, viewportWidth - tooltipWidth - MODEL_EFFICIENCY_TOOLTIP_VIEWPORT_PADDING));
    const rawTop = anchor.y - tooltipHeight / 2;
    const top = Math.max(
      MODEL_EFFICIENCY_TOOLTIP_VIEWPORT_PADDING,
      Math.min(rawTop, viewportHeight - tooltipHeight - MODEL_EFFICIENCY_TOOLTIP_VIEWPORT_PADDING),
    );
    tooltipEl.style.left = `${left}px`;
    tooltipEl.style.top = `${top}px`;
  };
}

function ModelEfficiencyCard({ rows, loading, isDark, isMobile }: { rows: AnalysisModelEfficiencyItem[]; loading: boolean; isDark: boolean; isMobile: boolean }) {
  const { t } = useTranslation();
  const chartTheme = useMemo(() => getChartTheme(isDark), [isDark]);
  const pricedRows = useMemo(() => rows.filter((row) => row.cost_available !== false && toNumber(row.total_tokens) > 0 && getModelEfficiencyRate(row) > 0), [rows]);
  const tooltipLabels = useMemo(() => ({
    totalTokens: t('usage_stats.total_tokens'),
    costPerMillion: t('usage_stats.analysis_cost_per_million_tokens'),
    requests: t('usage_stats.requests_count'),
  }), [t]);
  const pointRadii = useMemo(() => buildModelEfficiencyRadii(pricedRows.map((row) => toNumber(row.total_tokens))), [pricedRows]);
  const chartData = useMemo<ChartData<'scatter', EfficiencyPoint[], string>>(() => ({
    labels: pricedRows.map((row) => row.model),
    datasets: [{
      label: t('usage_stats.analysis_model_efficiency_title'),
      data: pricedRows.map((row) => ({
        x: toNumber(row.total_tokens),
        y: getModelEfficiencyRate(row),
        model: row.model,
        requests: toNumber(row.requests),
        cost: toNumber(row.cost_usd),
        totalTokens: toNumber(row.total_tokens),
        cacheReadRate: toNumber(row.cache_read_rate),
      })),
      pointRadius: pointRadii,
      pointHoverRadius: pointRadii.map((radius) => Math.min(MODEL_EFFICIENCY_MAX_RADIUS + MODEL_EFFICIENCY_HOVER_RADIUS_DELTA, radius + MODEL_EFFICIENCY_HOVER_RADIUS_DELTA)),
      backgroundColor: getEfficiencyPointFill,
      borderColor: pricedRows.map((_, index) => getEfficiencyPalette(index).base),
      borderWidth: 0,
      pointHoverBorderWidth: 0,
      clip: false,
    }],
  }), [pointRadii, pricedRows, t]);
  const chartOptions = useMemo<ChartOptions<'scatter'>>(() => ({
    responsive: true,
    maintainAspectRatio: false,
    layout: { padding: { top: 16, right: 24, bottom: 22, left: 18 } },
    plugins: {
      legend: { display: false },
      tooltip: {
        enabled: false,
        external: createModelEfficiencyTooltipHandler({ rows: pricedRows, labels: tooltipLabels }),
        backgroundColor: chartTheme.tooltipBg,
        titleColor: chartTheme.textPrimary,
        bodyColor: chartTheme.tooltipBody,
        borderColor: chartTheme.tooltipBorder,
        borderWidth: 1,
        callbacks: {
          title: () => [],
          label: (context) => {
            const row = pricedRows[context.dataIndex];
            if (!row) return '';
            return [
              row.model,
              `${t('usage_stats.total_tokens')}: ${formatCompactNumber(row.total_tokens)}`,
              `${t('usage_stats.analysis_cost_per_million_tokens')}: ${formatUsd(getModelEfficiencyRate(row))}`,
              `${t('usage_stats.requests_count')}: ${formatCompactNumber(row.requests)}`,
            ];
          },
        },
      },
    },
    scales: {
      x: {
        type: 'logarithmic',
        ...getLogScaleBounds(pricedRows.map((row) => toNumber(row.total_tokens))),
        grid: { color: chartTheme.grid },
        border: { color: chartTheme.axis },
        ticks: { color: chartTheme.textSecondary, font: { size: 10 }, maxTicksLimit: isMobile ? 4 : 5, callback: (value) => formatCompactNumber(Number(value)) },
      },
      y: {
        type: 'logarithmic',
        ...getLogScaleBounds(pricedRows.map((row) => getModelEfficiencyRate(row))),
        grid: { color: chartTheme.grid },
        border: { color: chartTheme.axis },
        ticks: { color: chartTheme.textSecondary, font: { size: 10 }, maxTicksLimit: isMobile ? 4 : 5, callback: (value) => formatUsd(Number(value)) },
      },
    },
  }), [chartTheme, isMobile, pricedRows, t, tooltipLabels]);
  useEffect(() => {
    removeModelEfficiencyTooltip();
  }, [pricedRows]);
  useEffect(() => () => {
    removeModelEfficiencyTooltip();
  }, []);
  const hasData = rows.length > 0;
  const hasPricedData = pricedRows.length > 0;
  const hasUnavailableCost = rows.some((row) => row.cost_available === false);
  return (
    <section className={`${styles.analysisCard} keeper-card-surface`}>
      <AnalysisCardHeader
        title={t('usage_stats.analysis_model_efficiency_title')}
        showPricingHint={hasUnavailableCost}
        hint={t('usage_stats.cost_need_price')}
      />
      {loading ? (
        <LoadState className={styles.emptyState} />
      ) : !hasData ? (
        <div className={styles.emptyState}>{t('usage_stats.no_data')}</div>
      ) : (
        <div className={styles.modelEfficiencyBody}>
          {hasPricedData ? (
            <div className={styles.efficiencyChartFrame}>
              <Scatter data={chartData} options={chartOptions} plugins={[modelEfficiencyTooltipPointerPlugin]} />
            </div>
          ) : (
            <div className={styles.emptyState}>{t('usage_stats.no_data')}</div>
          )}
        </div>
      )}
    </section>
  );
}

function Heatmap({ cells, apiKeys, apiKeyLabels, models, loading, isDark }: { cells: AnalysisHeatmapCell[]; apiKeys: string[]; apiKeyLabels: Record<string, string>; models: string[]; loading: boolean; isDark: boolean }) {
  const { t } = useTranslation();
  const [tooltip, setTooltip] = useState<FloatingTooltipState | null>(null);
  const cellMap = useMemo(() => new Map(cells.map((cell) => [`${cell.api_key}\0${cell.model}`, cell])), [cells]);
  // 固定汇总列按 API Key 聚合所有模型，确保与中间热力单元格使用同一数据口径。
  const rowTotals = useMemo(() => {
    const totals = new Map<string, { totalTokens: number; totalCost: number; costAvailable: boolean }>();
    apiKeys.forEach((apiKey) => totals.set(apiKey, { totalTokens: 0, totalCost: 0, costAvailable: true }));
    cells.forEach((cell) => {
      const total = totals.get(cell.api_key) ?? { totalTokens: 0, totalCost: 0, costAvailable: true };
      total.totalTokens += toNumber(cell.total_tokens);
      total.totalCost += toNumber(cell.cost_usd);
      total.costAvailable = total.costAvailable && cell.cost_available !== false;
      totals.set(cell.api_key, total);
    });
    return totals;
  }, [apiKeys, cells]);
  const hasUnavailableCost = useMemo(() => cells.some((cell) => cell.cost_available === false), [cells]);
  const maxHeatmapTokens = useMemo(
    () => cells.reduce((max, cell) => Math.max(max, toNumber(cell.total_tokens)), 0),
    [cells],
  );
  const heatmapGridMinWidth = Math.max(
    HEATMAP_GRID_BASE_MIN_WIDTH,
    HEATMAP_KEY_COLUMN_WIDTH
      + models.length * HEATMAP_MODEL_COLUMN_MIN_WIDTH
      + HEATMAP_SUMMARY_COLUMN_WIDTH * 2
      + (models.length + 2) * HEATMAP_GRID_GAP,
  );
  const getAPIKeyLabel = (apiKey: string) => apiKeyLabels[apiKey] || apiKey;
  const buildTooltipLines = (apiKey: string, model: string, cell: AnalysisHeatmapCell | undefined) => {
    const requests = toNumber(cell?.requests);
    const input = toNumber(cell?.input_tokens);
    const output = toNumber(cell?.output_tokens);
    const reasoning = toNumber(cell?.reasoning_tokens);
    const cacheRead = toNumber(cell?.cache_read_tokens);
    const cacheWrite = toNumber(cell?.cache_creation_tokens);
    const total = toNumber(cell?.total_tokens);
    const cost = toNumber(cell?.cost_usd);
    return [
      `${getAPIKeyLabel(apiKey)} / ${model}`,
      `${t('usage_stats.requests_count')}: ${formatCompactNumber(requests)}`,
      `${t('usage_stats.input_tokens')}: ${formatCompactNumber(input)}`,
      `${t('usage_stats.output_tokens')}: ${formatCompactNumber(output)}`,
      `${t('usage_stats.reasoning_tokens')}: ${formatCompactNumber(reasoning)}`,
      `${t('usage_stats.cache_read_tokens')}: ${formatCompactNumber(cacheRead)}`,
      `${t('usage_stats.cache_creation_tokens')}: ${formatCompactNumber(cacheWrite)}`,
      `${t('usage_stats.total_tokens')}: ${formatCompactNumber(total)}`,
      `${t('usage_stats.total_cost')}: ${formatUsd(cost)}`,
    ];
  };
  const showTooltip = (
    lines: string[],
    event: MouseEvent<HTMLDivElement> | FocusEvent<HTMLDivElement>,
  ) => {
    const viewportWidth = typeof window === 'undefined' ? 1024 : window.innerWidth;
    const viewportHeight = typeof window === 'undefined' ? 768 : window.innerHeight;
    const rect = event.currentTarget.getBoundingClientRect();
    const pointerX = 'clientX' in event && event.clientX > 0 ? event.clientX : rect.left + rect.width / 2;
    const pointerY = 'clientY' in event && event.clientY > 0 ? event.clientY : rect.top + rect.height / 2;
    const left = Math.max(
      HEATMAP_TOOLTIP_VIEWPORT_PADDING,
      Math.min(pointerX + HEATMAP_TOOLTIP_CURSOR_OFFSET, viewportWidth - HEATMAP_TOOLTIP_MAX_WIDTH - HEATMAP_TOOLTIP_VIEWPORT_PADDING),
    );
    const placement = pointerY > viewportHeight - 220 ? 'above' : 'below';
    const y = pointerY + (placement === 'above' ? -HEATMAP_TOOLTIP_CURSOR_OFFSET : HEATMAP_TOOLTIP_CURSOR_OFFSET);
    setTooltip({ lines, x: left, y, placement });
  };
  const hideTooltip = () => setTooltip(null);
  const floatingTooltip = tooltip ? (
    <div
      className={styles.heatmapFloatingTooltip}
      role="tooltip"
      style={{
        left: tooltip.x,
        top: tooltip.y,
        transform: tooltip.placement === 'above' ? 'translateY(-100%)' : undefined,
      }}
    >
      {tooltip.lines.map((line, index) => (
        <span key={`${index}-${line}`} className={index === 0 ? styles.heatmapTooltipTitle : ''}>{line}</span>
      ))}
    </div>
  ) : null;
  return (
    <section className={`${styles.analysisCard} ${styles.heatmapCard} ${styles.enterStep3} keeper-card-surface ${isDark ? styles.heatmapCardDark : styles.heatmapCardLight}`}>
      <AnalysisCardHeader
        title={t('usage_stats.analysis_heatmap_title')}
        showPricingHint={hasUnavailableCost}
        hint={t('usage_stats.cost_need_price')}
      />
      {loading ? (
        <LoadState className={styles.emptyState} />
      ) : cells.length === 0 ? (
        <div className={styles.emptyState}>{t('usage_stats.no_data')}</div>
      ) : (
        <>
          <div className={styles.analysisChartSurface}>
            <div className={styles.heatmapScroller}>
              <div
                className={styles.heatmapGrid}
                style={{
                  gridTemplateColumns: `var(--heatmap-key-column-width) repeat(${models.length}, minmax(${HEATMAP_MODEL_COLUMN_MIN_WIDTH}px, 1fr)) repeat(2, var(--heatmap-summary-column-width))`,
                  minWidth: heatmapGridMinWidth,
                } as CSSProperties}
              >
                <div className={`${styles.heatmapCorner} ${styles.heatmapKeyColumn}`}>{t('usage_stats.analysis_heatmap_api_key')}</div>
                {models.map((model) => (
                  <div
                    key={model}
                    className={`${styles.heatmapHeaderCell} ${styles.heatmapModelHeaderCell}`}
                    data-full-name={model}
                    tabIndex={0}
                    aria-label={model}
                    onMouseEnter={(event) => showTooltip([model], event)}
                    onMouseMove={(event) => showTooltip([model], event)}
                    onMouseLeave={hideTooltip}
                    onFocus={(event) => showTooltip([model], event)}
                    onBlur={hideTooltip}
                  >
                    <span className={`${styles.heatmapTruncatedLabel} ${styles.heatmapModelLabel}`}>{model}</span>
                  </div>
                ))}
                <div className={`${styles.heatmapHeaderCell} ${styles.heatmapSummaryHeaderCell} ${styles.heatmapTotalTokensColumn}`}>
                  {t('usage_stats.total_tokens')}
                </div>
                <div className={`${styles.heatmapHeaderCell} ${styles.heatmapSummaryHeaderCell} ${styles.heatmapTotalCostColumn}`}>
                  {t('usage_stats.total_cost')}
                </div>
                {apiKeys.map((apiKey) => {
                  const apiKeyLabel = getAPIKeyLabel(apiKey);
                  const rowTotal = rowTotals.get(apiKey) ?? { totalTokens: 0, totalCost: 0, costAvailable: true };
                  const formattedTotalTokens = formatCompactNumber(rowTotal.totalTokens);
                  const formattedTotalCost = formatUsd(rowTotal.totalCost);
                  const apiKeyColumnLabel = t('usage_stats.analysis_heatmap_api_key');
                  const summaryTooltipLines = [
                    apiKeyLabel,
                    `${t('usage_stats.total_tokens')}: ${formattedTotalTokens}`,
                    `${t('usage_stats.total_cost')}: ${formattedTotalCost}`,
                  ];
                  const apiKeyAriaLabel = `${apiKeyColumnLabel}: ${apiKeyLabel}, ${summaryTooltipLines.slice(1).join(', ')}`;
                  const totalTokensAriaLabel = `${t('usage_stats.total_tokens')}: ${formattedTotalTokens}, ${apiKeyColumnLabel}: ${apiKeyLabel}`;
                  const totalCostAriaLabel = `${t('usage_stats.total_cost')}: ${formattedTotalCost}, ${apiKeyColumnLabel}: ${apiKeyLabel}`;
                  return (
                    <div key={apiKey} className={styles.heatmapRowContents}>
                      <div
                        className={`${styles.heatmapRowLabel} ${styles.heatmapKeyColumn}`}
                        tabIndex={0}
                        aria-label={apiKeyAriaLabel}
                        onMouseEnter={(event) => showTooltip(summaryTooltipLines, event)}
                        onMouseMove={(event) => showTooltip(summaryTooltipLines, event)}
                        onMouseLeave={hideTooltip}
                        onFocus={(event) => showTooltip(summaryTooltipLines, event)}
                        onBlur={hideTooltip}
                      >
                        <span className={styles.heatmapKeyMarker} aria-hidden="true" />
                        <span className={`${styles.heatmapTruncatedLabel} ${styles.heatmapKeyLabel}`}>{apiKeyLabel}</span>
                      </div>
                      {models.map((model) => {
                        const cell = cellMap.get(`${apiKey}\0${model}`);
                        const heatmapTokens = toNumber(cell?.total_tokens);
                        const intensity = getHeatmapVisualIntensity(heatmapTokens, maxHeatmapTokens);
                        const tooltipLines = buildTooltipLines(apiKey, model, cell);
                        return (
                          <div
                            key={`${apiKey}-${model}`}
                            className={styles.heatmapCell}
                            style={{
                              background: getHeatmapCellColor(intensity, isDark),
                              color: getHeatmapCellTextColor(intensity, isDark),
                            } as CSSProperties}
                            tabIndex={0}
                            aria-label={tooltipLines.join(', ')}
                            data-tooltip={tooltipLines.join('\n')}
                            onMouseEnter={(event) => showTooltip(tooltipLines, event)}
                            onMouseMove={(event) => showTooltip(tooltipLines, event)}
                            onMouseLeave={hideTooltip}
                            onFocus={(event) => showTooltip(tooltipLines, event)}
                            onBlur={hideTooltip}
                          >
                            <span className={styles.heatmapCellTokenValue}>
                              {formatCompactNumber(heatmapTokens)}
                            </span>
                          </div>
                        );
                      })}
                      <div
                        className={`${styles.heatmapSummaryCell} ${styles.heatmapTotalTokensColumn}`}
                        tabIndex={0}
                        aria-label={totalTokensAriaLabel}
                        onMouseEnter={(event) => showTooltip(summaryTooltipLines, event)}
                        onMouseMove={(event) => showTooltip(summaryTooltipLines, event)}
                        onMouseLeave={hideTooltip}
                        onFocus={(event) => showTooltip(summaryTooltipLines, event)}
                        onBlur={hideTooltip}
                      >
                        <span className={styles.heatmapTotalTokenValue}>{formattedTotalTokens}</span>
                      </div>
                      <div
                        className={`${styles.heatmapSummaryCell} ${styles.heatmapTotalCostColumn}`}
                        data-cost-available={rowTotal.costAvailable}
                        tabIndex={0}
                        aria-label={totalCostAriaLabel}
                        onMouseEnter={(event) => showTooltip(summaryTooltipLines, event)}
                        onMouseMove={(event) => showTooltip(summaryTooltipLines, event)}
                        onMouseLeave={hideTooltip}
                        onFocus={(event) => showTooltip(summaryTooltipLines, event)}
                        onBlur={hideTooltip}
                      >
                        <span className={styles.heatmapTotalCostValue}>{formattedTotalCost}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <div className={styles.heatmapLegend} aria-label={t('usage_stats.analysis_heatmap_legend')}>
            <span>{t('usage_stats.analysis_heatmap_low')}</span>
            <span className={styles.heatmapLegendRamp} aria-hidden="true" />
            <span>{t('usage_stats.analysis_heatmap_high')}</span>
          </div>
          {floatingTooltip ? (typeof document !== 'undefined' ? createPortal(floatingTooltip, document.body) : floatingTooltip) : null}
        </>
      )}
    </section>
  );
}

export function AnalysisPanel({
  analysis,
  loading,
  failed = false,

  latencyDiagnostics,
  latencyLoading = false,
  latencyError = '',
  subscriptionQuotas,
  subscriptionQuotasLoading,
  subscriptionQuotasError,
  isDark,
  isMobile,
  compositionDimensions = DEFAULT_COMPOSITION_DIMENSIONS,
  modelSpeedPreferenceScope = 'admin',
  modelSpeedQueryKey = '',
  modelSpeedRefreshSignal,
  chartRefreshSignal,
  latencyRefreshSignal,
}: AnalysisPanelProps) {
  const { t } = useTranslation();
  const tokenRows = useMemo(() => buildTokenUsageRows(analysis?.token_usage ?? [], analysis?.granularity ?? 'hourly', analysis?.timezone), [analysis]);
  const apiComposition = analysis?.api_key_composition ?? EMPTY_COMPOSITION_ITEMS;
  const modelComposition = analysis?.model_composition ?? EMPTY_COMPOSITION_ITEMS;
  const credentialsComposition = analysis?.credentials_composition ?? EMPTY_COMPOSITION_ITEMS;
  const aiProviderComposition = analysis?.ai_provider_composition ?? EMPTY_COMPOSITION_ITEMS;
  const analysisWindowMinutes = useMemo(() => calculateAnalysisWindowMinutes(analysis), [analysis]);
  const coreFailed = failed && !analysis;
  const pairedGridRef = useRef<HTMLDivElement | null>(null);
  const compositionTabs = useMemo<CompositionTab[]>(() => {
    const tabs: Record<AnalysisCompositionDimension, CompositionTab> = {
      api_key: { id: 'api_key', label: t('usage_stats.analysis_composition_api_key_tab'), items: apiComposition },
      model: { id: 'model', label: t('usage_stats.analysis_composition_model_tab'), items: modelComposition },
      credentials: { id: 'credentials', label: t('usage_stats.analysis_composition_credentials_tab'), items: credentialsComposition },
      ai_provider: { id: 'ai_provider', label: t('usage_stats.analysis_composition_ai_provider_tab'), items: aiProviderComposition },
    };
    return compositionDimensions.map((dimension) => tabs[dimension]);
  }, [apiComposition, modelComposition, credentialsComposition, aiProviderComposition, compositionDimensions, t]);

  useLayoutEffect(() => {
    const grid = pairedGridRef.current;
    if (!grid) return;
    const cards = Array.from(grid.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
    const titleLines = cards
      .map((card) => card.querySelector<HTMLElement>(`.${styles.cardTitleLine}`))
      .filter((line): line is HTMLElement => Boolean(line));

    const syncHeaderHeight = () => {
      if (cards.length < 2 || titleLines.length < 2) {
        grid.style.removeProperty('--paired-header-height');
        return;
      }
      const firstTop = cards[0].getBoundingClientRect().top;
      const secondTop = cards[1].getBoundingClientRect().top;
      // 仅在桌面双栏左右并排时同步头部最小高度，单列堆叠时清除变量以免产生多余留白。
      if (Math.abs(firstTop - secondTop) > 1) {
        grid.style.removeProperty('--paired-header-height');
        return;
      }
      // 测量内部自然内容轨道 .cardTitleLine，避免被 .cardHeader 的 min-height 反噬导致无法缩回。
      const maxTitleHeight = titleLines.reduce(
        (max, line) => Math.max(max, line.getBoundingClientRect().height),
        0,
      );
      if (maxTitleHeight > 0) {
        grid.style.setProperty('--paired-header-height', `${Math.ceil(maxTitleHeight)}px`);
      } else {
        grid.style.removeProperty('--paired-header-height');
      }
    };

    syncHeaderHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncHeaderHeight);
    observer.observe(grid);
    titleLines.forEach((line) => observer.observe(line));
    return () => observer.disconnect();
  }, [analysis, loading, isMobile, compositionTabs]);

  return (
    <ChartLifecycleProvider queryKey={modelSpeedQueryKey} source={analysis} refreshSignal={chartRefreshSignal}>
    <div className={styles.analysisPanel}>
      {/* 主数据没有加载成功时，用一处说明代替多张“暂无数据”卡片；延迟与订阅限额独立请求，照常显示。 */}
      {coreFailed ? <LoadState className="keeper-card-surface" failure={t('usage_stats.analysis_load_failed')} /> : <>
      <TokenUsageChart rows={tokenRows} summary={analysis?.cost_summary} loading={loading} isDark={isDark} isMobile={isMobile} />
      <div ref={pairedGridRef} className={`${styles.insightGrid} ${styles.enterStep1}`}>
        <CompositionPanel tabs={compositionTabs} loading={loading} isDark={isDark} windowMinutes={analysisWindowMinutes} />
        <TopModelsCard
          modelUsage={analysis?.model_usage}
          composition={modelComposition}
          windowMinutes={analysisWindowMinutes}
          granularity={analysis?.granularity ?? 'hourly'}
          timezone={analysis?.timezone}
          loading={loading}
          isDark={isDark}
          isMobile={isMobile}
        />
      </div>
      </>}
      <ChartLifecycleProvider queryKey={modelSpeedQueryKey} source={latencyDiagnostics} refreshSignal={latencyRefreshSignal}>
        <LatencyDiagnosticsCard diagnostics={latencyDiagnostics} loading={latencyLoading} error={latencyError} isDark={isDark} isMobile={isMobile} />
      </ChartLifecycleProvider>
      {!coreFailed && <>
      <div className={`${styles.insightGrid} ${styles.enterStep3}`}>
        <AnalysisModelSpeedCard speed={analysis?.model_speed} granularity={analysis?.granularity ?? 'hourly'} loading={loading} isDark={isDark} isMobile={isMobile} timezone={analysis?.timezone} preferenceScope={modelSpeedPreferenceScope} queryKey={modelSpeedQueryKey} refreshSignal={modelSpeedRefreshSignal} />
        <ModelEfficiencyCard rows={analysis?.model_efficiency ?? []} loading={loading} isDark={isDark} isMobile={isMobile} />
      </div>
      <Heatmap cells={analysis?.heatmap?.cells ?? []} apiKeys={analysis?.heatmap?.api_keys ?? []} apiKeyLabels={analysis?.heatmap?.api_key_labels ?? {}} models={analysis?.heatmap?.models ?? []} loading={loading} isDark={isDark} />
      </>}
      {(subscriptionQuotas !== undefined || subscriptionQuotasLoading !== undefined || subscriptionQuotasError !== undefined) && (
        <SubscriptionQuotaValueCard
          data={subscriptionQuotas}
          loading={subscriptionQuotasLoading ?? false}
          error={subscriptionQuotasError}
        />
      )}
    </div>
    </ChartLifecycleProvider>
  );
}
