// Production weather report, following 北京天气日报_改进版.pptx.
import { createCanvas, GlobalFonts, Image } from '@napi-rs/canvas';
import { Chart, registerables } from 'chart.js';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prepareWeatherChart } from './weather-chart.mjs';
import { localTime } from './weather.mjs';
import { unavailableOutdoorIndex, validOutdoorIndex } from './outdoor-summary.mjs';
import { encodePngTiles } from './png-strips.mjs';
import { CHINESE_FONT } from './render-fonts.mjs';
import { TEMPERATURE_STOPS, PM25_BANDS, temperatureColor, temperatureTextColor, pm25Band } from './chart-colors.mjs';

Chart.register(...registerables);
const assets = name => fileURLToPath(new URL(`../public/weather-report/${name}`, import.meta.url));
const noto = ['C:/Windows/Fonts/NotoSansSC-VF.ttf', '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'].find(existsSync);
if (noto) GlobalFonts.registerFromPath(noto, 'Weather Noto');
GlobalFonts.registerFromPath(assets('GeistMono.ttf'), 'Weather Mono');
const FONT = noto ? 'Weather Noto' : CHINESE_FONT, MONO = `Weather Mono, ${FONT}`;
export const WEATHER_REPORT_STYLE = Object.freeze({
  width: 440, scale: 3 * Math.SQRT2, background: '#f4f6f3', ink: '#142a32', muted: '#66766f',
  border: '#e0e8e3', cloud: '#b8b8b8', cloudFill: '#e8e8e8', rain: '#3986c8',
});
const S = WEATHER_REPORT_STYLE;
const emptyGlyph = createCanvas(1, 1).toBuffer('image/png');
async function releaseOutdoorGlyph(glyph) {
  if (!glyph) return;
  if ('getContext' in glyph) { glyph.width = 1; glyph.height = 1; }
  else { glyph.src = emptyGlyph; await glyph.decode(); }
}
// Decode only the selected brush, within the existing image-render queue.
async function loadOutdoorGlyph(index) {
  if (index?.status !== 'complete') return null;
  const key = { '夯': 'excellent', '可': 'fair', '拉': 'poor' }[index.character];
  if (!key) return null;
  const glyph = new Image(); glyph.src = readFileSync(assets(`outdoor/${key}.png`));
  await glyph.decode();
  if (!index.gold&&!index.dailyDanger) return glyph;
  const gold = createCanvas(glyph.width, glyph.height), c = gold.getContext('2d');
  c.drawImage(glyph, 0, 0); c.globalCompositeOperation = 'source-in';
  const color = c.createLinearGradient(0, 0, glyph.width, glyph.height);
  color.addColorStop(0, '#b67c12'); color.addColorStop(0.48, '#e6bf58'); color.addColorStop(1, '#9c6810');
  c.fillStyle = index.dailyDanger?'#c42336':color; c.fillRect(0, 0, glyph.width, glyph.height);
  await releaseOutdoorGlyph(glyph);
  return gold;
}
import {conditionKeys} from './weather-conditions.mjs';
import {weatherScene} from './weather-scene.mjs';
import {sunrise} from './report-art.mjs';
/** Rendering accepts only the already-classified summary for this report's first calendar day. */
export function weatherReportCondition(weather,date) {
  const value=weather?.weatherSummary;
  return value?.date===date&&conditionKeys.includes(value.icon)&&Number.isInteger(value.code)&&
    typeof value.label==='string'&&/^[\p{Script=Han}]{1,16}$/u.test(value.label)?value:null;
}
const number = v => typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v * 10) / 10) : '—';
const valid = values => values.filter(v => typeof v === 'number' && Number.isFinite(v));
const limits = values => { const v = valid(values); return v.length ? [Math.min(...v), Math.max(...v)] : [null, null]; };
const total = values => values.length && values.every(v => typeof v === 'number' && Number.isFinite(v)) ? values.reduce((a, b) => a + b, 0) : null;
const range = (values, unit = '') => { const [lo, hi] = limits(values); return lo === null ? '缺数据' : `${number(lo)}–${number(hi)}${unit}`; };
const timeSpan = row => `${String(row.start).slice(11, 16)}–${String(row.end).slice(11, 16)}`;
const HAZE_LABELS = ['高通透', '轻度霾', '中度霾', '重度霾'];
const dayDate = date => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
const levels = { suitable: ['较适宜', '#256c64', '#eff6f2'], caution: ['注意条件', '#8a6539', '#f6f1e8'], avoid: ['建议室内', '#9b4155', '#fbf3f0'], expired: ['已结束', '#7b8983', '#f3f5f3'], unknown: ['数据不足', '#66766f', '#f3f5f3'] };

function text(c, value, x, y, size = 11, color = S.ink, weight = 400, { mono = false, align = 'left', maxWidth } = {}) {
  c.save(); c.font = `${weight} ${size}px ${mono ? MONO : FONT}`; c.fillStyle = color; c.textAlign = align;
  c.fillText(String(value), x, y, maxWidth); c.restore();
}
function wrap(c, value, x, y, width, size = 11, color = S.muted, lineHeight = 17, maxLines = 2) {
  c.save(); c.font = `400 ${size}px ${FONT}`;
  const lines = []; let line = '';
  for (const ch of String(value)) {
    if (c.measureText(line + ch).width > width && line) { lines.push(line); line = ch; }
    else line += ch;
  }
  if (line) lines.push(line);
  lines.slice(0, maxLines).forEach((row, i) => text(c, row, x, y + i * lineHeight, size, color)); c.restore();
  return Math.min(lines.length, maxLines) * lineHeight;
}
function rect(c, x, y, w, h, color, radius = 17, stroke) {
  c.save(); c.beginPath(); c.roundRect(x, y, w, h, radius); c.fillStyle = color; c.fill();
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1; c.stroke(); } c.restore();
}
function card(c, y, h, index, title, source, color = '#2b7a78') {
  rect(c, 20, y, 400, h, '#ffffff', 18, S.border);
  text(c, index, 36, y + 30, 11, color, 500, { mono: true });
  text(c, title, 58, y + 32, 17, S.ink, 700);
  text(c, source, 404, y + 30, 8.5, '#7b8983', 400, { mono: true, align: 'right', maxWidth: 140 });
}
function gradient(chart, stops) {
  const y = chart.scales.y;
  if (!y) return stops[0].color;
  const lo = stops[0].value, hi = stops.at(-1).value;
  const g = chart.ctx.createLinearGradient(0, y.getPixelForValue(lo), 0, y.getPixelForValue(hi));
  for (const s of stops) g.addColorStop((s.value - lo) / (hi - lo), s.color);
  return g;
}
function airGradient(chart) {
  const y = chart.scales.y;
  if (!y) return PM25_BANDS[0].lineColor;
  // Soften only a 3 CSS-pixel-high strip around each concentration boundary.
  // All band interiors, thresholds, numeric labels and legend swatches stay fixed.
  const pixels = Math.abs(y.getPixelForValue(y.max) - y.getPixelForValue(y.min));
  const halfTransition = pixels > 0 ? (y.max - y.min) * 1.5 / pixels : 0;
  const stops = [{ value: 0, color: PM25_BANDS[0].lineColor }];
  PM25_BANDS.slice(0, -1).forEach((s, i) => {
    const lower = i ? PM25_BANDS[i - 1].upper : 0;
    const half = Math.min(halfTransition, (s.upper - lower) / 4, (PM25_BANDS[i + 1].upper - s.upper) / 4);
    stops.push({ value: s.upper - half, color: s.lineColor }, { value: s.upper + half, color: PM25_BANDS[i + 1].lineColor });
  });
  stops.push({ value: 500, color: PM25_BANDS.at(-1).lineColor });
  return gradient(chart, stops);
}
function tempLegend(c) {
  const left = 239, width = 165, top = 505;
  text(c, '固定温标 °C', left, top - 10, 9, S.muted);
  const g = c.createLinearGradient(left, 0, left + width, 0);
  TEMPERATURE_STOPS.forEach((s, i) => g.addColorStop(i / (TEMPERATURE_STOPS.length - 1), s.color));
  rect(c, left, top, width, 4, g, 2);
  TEMPERATURE_STOPS.forEach((s, i) => text(c, s.value, left + i * width / 5, top + 18, 8.5, S.muted, 400, { mono: true, align: 'center' }));
}
function airLegend(c, y) {
  const labels = ['0–35', '35–60', '60–115', '115–150', '150–250', '>250'], width = 368 / 6;
  PM25_BANDS.forEach((s, i) => {
    rect(c, 36 + i * width, y, width - 3, 4, s.lineColor, 1.5);
    text(c, labels[i], 36 + (i + 0.5) * width - 1.5, y + 18, 8.1, S.muted, 400, { mono: true, align: 'center' });
  });
}
function boundary() {
  return { id: 'reportMidnight', beforeDatasetsDraw(chart) {
    const { ctx: c, chartArea: a, scales: { x } } = chart;
    c.save(); c.strokeStyle = '#cbd7d0'; c.lineWidth = 0.8; c.setLineDash([3, 4]);
    c.beginPath(); c.moveTo(x.getPixelForValue(24), a.top); c.lineTo(x.getPixelForValue(24), a.bottom); c.stroke(); c.restore();
  } };
}
function extrema(kind) {
  return { id: `reportExtrema-${kind}`, afterDatasetsDraw(chart) {
    const dataset = chart.data.datasets[0], points = chart.getDatasetMeta(0).data;
    const chosen = [];
    for (let day = 0; day < 2; day++) {
      const series = dataset.data.map((p, i) => ({ value: p.y, i })).slice(day * 24, (day + 1) * 24).filter(p => p.value !== null);
      if (!series.length) continue;
      if (kind === 'temperature') chosen.push(series.reduce((a, b) => a.value <= b.value ? a : b));
      chosen.push(series.reduce((a, b) => a.value >= b.value ? a : b));
    }
    const seen = new Set(), placed = [];
    for (const { value, i } of chosen) {
      if (seen.has(i)) continue; seen.add(i);
      const p = points[i], c = chart.ctx, a = chart.chartArea;
      const color = kind === 'temperature' ? temperatureTextColor(value) : pm25Band(value)?.lineColor || S.muted;
      const label = number(value) + (kind === 'temperature' ? '°' : '');
      c.save(); c.font = `500 9px ${MONO}`;
      const width = c.measureText(label).width + 6;
      const x = Math.max(a.left, Math.min(p.x - width / 2, a.right - width));
      let y = Math.max(a.top + 2, p.y - 18);
      if (placed.some(b => x < b.x + b.w && x + width > b.x && Math.abs(y - b.y) < 15)) y = Math.min(a.bottom - 14, p.y + 7);
      if (placed.some(b => x < b.x + b.w && x + width > b.x && Math.abs(y - b.y) < 15)) { c.restore(); continue; }
      placed.push({ x, y, w: width });
      c.strokeStyle = '#ffffff'; c.lineWidth = 3; c.lineJoin = 'round'; c.strokeText(label, x + 3, y + 10);
      c.fillStyle = color; c.fillText(label, x + 3, y + 10);
      c.beginPath(); c.arc(p.x, p.y, 2.8, 0, Math.PI * 2); c.fillStyle = '#fff'; c.fill(); c.strokeStyle = color; c.lineWidth = 1.5; c.stroke(); c.restore();
    }
  } };
}
function plot(c, { top, height = 147, min, max, percent = false, dual = false, datasets, plugins = [] }) {
  const transform=c.getTransform(),pixelTop=top*transform.d+transform.f;
  if(pixelTop+height*transform.d<0||pixelTop>c.canvas.height)return;
  const width = dual ? 344 : 368, surface = createCanvas(width, height);
  const axes = { min, max, offset: true, afterFit: s => { s.width = 31; },
    border: { display: false }, grid: { color: '#e6ece8', drawTicks: false },
    ticks: { color: '#728078', font: { family: MONO, size: 9 }, padding: 5, maxTicksLimit: 5,
      ...(percent ? { stepSize: 25, callback: v => `${v}%` } : {}) } };
  const chart = new Chart(surface.getContext('2d'), { type: 'line', data: { datasets: datasets.map(d => ({
    type: 'line', pointRadius: ctx=>{const i=ctx.dataIndex,rows=ctx.dataset.data;return Number.isFinite(rows[i]?.y)&&!Number.isFinite(rows[i-1]?.y)&&!Number.isFinite(rows[i+1]?.y)?2:0;}, borderWidth: 2.5, spanGaps: false, cubicInterpolationMode: 'monotone', tension: 0.25, clip: 3, ...d,
  })) }, options: { responsive: false, animation: false, devicePixelRatio: S.scale,
    layout: { padding: { top: 11, bottom: 0 } }, plugins: { legend: { display: false }, tooltip: { enabled: false } },
    scales: {
      x: { type: 'linear', min: 0, max: 48, offset: false, grid: { display: false }, border: { display: false },
        ticks: { stepSize: 12, autoSkip: false, maxRotation: 0, padding: 10, color: '#728078', font: { family: MONO, size: 8.7 },
          callback: value => value === 48 ? '24:00' : `${String(value % 24).padStart(2, '0')}:00` } },
      y: { ...axes },
      yRight: { ...axes, position: 'right', afterFit: s => { s.width = dual ? 43 : 31; }, grid: { display: false },
        ticks: { ...axes.ticks, color: dual ? '#8b8b8b' : '#ffffff', callback: value => dual ? `${value}%` : '' } },
    } }, plugins: [boundary(), ...plugins] });
  try {
    c.drawImage(surface, dual ? 48 : 36, top, width, height);
    if (!datasets.some(d => d.data.some(p => p.y !== null))) text(c, '暂无有效数据', 220, top + height / 2, 12, S.muted, 400, { align: 'center' });
  } finally { chart.destroy(); surface.width = 1; surface.height = 1; }
}
function dates(c, model, y) {
  const label=(date,day)=>day===date.slice(5)?dayDate(date):[dayDate(date),day].join(' ');
  text(c,label(model.date,model.dayLabels[0]),145,y,9,S.muted,400,{align:'center'});
  text(c,label(model.nextDate,model.dayLabels[1]),297,y,9,S.muted,400,{align:'center'});
}
const points = (values, offset = 0) => values.map((y, i) => ({ x: i + offset, y }));
function dailyAdvice(c, analysis, firstDay) {
  const { word, suffix, causes = [] } = analysis.recommendation;
  const danger = analysis.dailyDanger;
  const reasons = danger?.reasons ?? causes;
  const ink = danger ? '#922036' : '#704437';
  rect(c, 40, 357, 360, 42, danger ? '#fff0f0' : '#f5e7d9', 12);
  if (analysis.status !== 'complete') {
    const rated = analysis.periods.find(row => row.status === 'complete');
    const unrated = analysis.periods.filter(row => row.status !== 'complete');
    const summary = rated ? `${firstDay}仅${rated.name}已评级 · ${number(rated.displayScore)} 分 · ${rated.gold ? '夯中夯' : rated.character}`
      : `${firstDay}暂不评级`;
    text(c, [summary, analysis.snowNotice].filter(Boolean).join(' · '), 52, 375, 13, ink, 650, { maxWidth: 336 });
    const reason = unrated.length === 2 && unrated[0].reason === unrated[1].reason ? unrated[0].reason
      : unrated.map(row => row.name + ' ' + row.reason).join(' · ');
    text(c, reason, 52, 391, 10, ink, 400, { maxWidth: 336 });
    return;
  }
  const score = number(analysis.displayScore) + ' 分';
  const separateSnowLine = reasons.length > 0 && Boolean(analysis.snowNotice);
  c.save();
  if (separateSnowLine) c.translate(0, -6);
  const suitableHalfDay = !danger && suffix === '宜户外活动' && word !== '全天';
  const prefix = firstDay + (suitableHalfDay ? '宜' : '');
  c.save(); c.font = '650 14px ' + FONT;
  const badgeX = 52 + c.measureText(prefix).width + 3;
  c.restore();
  text(c, prefix, 52, 383, 14, ink, 650);
  rect(c, badgeX, 365, 39, 26, danger ? '#922036' : '#19434a', 7);
  text(c, word, badgeX + 19.5, 383, 14, '#ffffff', 650, { align: 'center' });
  const adviceX = badgeX + 42;
  const advice = danger ? '不宜户外活动' : suitableHalfDay ? '户外活动' : suffix;
  text(c, advice, adviceX, 383, 14, ink, 650);
  if (reasons.length || analysis.snowNotice) {
    c.save();
    c.font = '650 14px ' + FONT;
    const reasonX = adviceX + c.measureText(advice).width + 6;
    c.font = '700 16px ' + MONO;
    const reasonWidth = 388 - c.measureText(score).width - 8 - reasonX;
    c.font = '500 11px ' + FONT;
    let label = reasons.length ? reasons.join('、') : analysis.snowNotice;
    if (danger && reasons.length > 1 && c.measureText(label).width > reasonWidth) {
      label = reasons[0] + '等 ' + reasons.length + ' 项';
    }
    c.restore();
    text(c, label, reasonX, 383, 11, ink, 500, { maxWidth: reasonWidth });
  }
  text(c, score, 388, 383, 16, ink, 700, { mono: true, align: 'right' });
  c.restore();
  if (separateSnowLine) text(c, analysis.snowNotice, 52, 394, 10, ink, 500);
}

function exercise(c, analysis, city, y) {
  card(c, y, 244, '04', '户外时段', city);
  const styles = {
    poor: { ink: '#9b4155', background: '#fbf3f0' },
    fair: { ink: '#8a6539', background: '#f6f1e8' },
    excellent: { ink: '#256c64', background: '#eff6f2' },
    gold: { ink: '#9b701a', background: '#faf3df' },
    unknown: { ink: S.muted, background: '#f3f5f3' },
  };
  analysis.periods.forEach((row, i) => {
    const yy = y + 56 + i * 92, style = styles[row.grade], d = row.conditions;
    const selected = row.name === analysis.bestPeriod;
    rect(c, 36, yy, 368, 80, style.background, 13, selected ? '#c8baa5' : undefined);
    text(c, row.name, 48, yy + 24, 13, S.ink, 650);
    text(c, String(row.startHour).padStart(2, '0') + ':00–' + String(row.endHour).padStart(2, '0') + ':00', 88, yy + 23, 10, S.muted, 400, { mono: true });
    text(c, row.status === 'complete' ? number(row.displayScore) + ' 分 · ' + (row.gold ? '夯中夯' : row.character) : '暂不评级', 392, yy + 24, 12, style.ink, 650, { mono: true, align: 'right' });
    if (d) {
      const rain = d.rainTotal === null ? '雨量数据不全' : '雨量 ' + d.rainTotal.toFixed(1) + ' mm';
      text(c, '云量 ' + Math.round(d.cloudMean) + '% · PM2.5预报峰值 ' + number(d.pm25Peak) + ' μg/m³ · ' + rain, 48, yy + 46, 9.7, '#6f625d', 400, { maxWidth: 344 });
    }
    text(c, row.reason, 48, yy + (d ? 66 : 51), 10.5, analysis.dailyDanger?'#b51d31':style.ink, 500, { maxWidth: 344 });
  });
  return y + 244;
}

/** Receives verified forecasts and existing Python rule results. */
function reportColumn({ inputs, analysis: legacyAnalysis = null, morning = false }) {
  const model = prepareWeatherChart(inputs);
  if (model.cities.length !== 1) throw new Error('WEATHER_REPORT_SINGLE_CITY_REQUIRED');
  if (legacyAnalysis && (legacyAnalysis.date !== model.date || legacyAnalysis.city !== model.cities[0])) throw new Error('WEATHER_REPORT_ANALYSIS_MISMATCH');
  const analysis = inputs.outdoorIndex || unavailableOutdoorIndex(model.date, model.cities[0]);
  if (!validOutdoorIndex(analysis, model.date, model.cities[0])) throw new Error('WEATHER_REPORT_ANALYSIS_MISMATCH');
  const s = model.weatherSeries[0], air = model.airSeries, today = s.temperatureC.slice(0, 24);
  const weather = inputs.weather[0];
  const visualCrossing = weather?.source?.model==='ecmwf_2'&&weather.source.provider==='Visual Crossing';
  const weatherSource = visualCrossing ? 'ECMWF / Visual Crossing' : ['ecmwf_ifs','ecmwf_ifs025'].includes(weather?.source?.model) ? 'ECMWF IFS / Open-Meteo' : weather ? '来源未标注' : '未获取';
  const airModel = inputs.air?.source?.model;
  const airSource = airModel === 'daily_selection' ? inputs.air.source.name : airModel === 'gefs_aerosols' ? 'NOAA GEFS-Aerosols'
    : ['cams_global','cams_europe'].includes(airModel) ? 'CAMS / ECMWF' : inputs.air ? '来源未标注' : '未获取';
  const archiveTime = Date.parse(weather?.archiveFetchedAt);
  const firstDay=model.dayLabels[0]==='今天'?'今日':model.dayLabels[0];
  const condition=weatherReportCondition(inputs.weather[0],model.date);
  const [low, high] = limits(today), todayRain = total(s.precipitationMm.slice(0, 24)), tomorrowRain = total(s.precipitationMm.slice(24));
  const todayAir = air.values.slice(0, 24), todayPeak = limits(todayAir)[1];
  const extraHeight = 244;
  const footer = analysis ? 1410 + extraHeight + 24 : 1420;
  const reasons=analysis.dailyDanger?.reasons||[];
  const noticeHeight=reasons.length?57+20*reasons.length:0;
  const emptyTemp=!s.temperatureC.some(Number.isFinite);
  const emptyAir=!air.values.some(Number.isFinite);
  const emptyRain=![...s.cloudCoverPct,...s.precipitationProbabilityPct].some(Number.isFinite);
  const compact=48;
  const saved=(emptyTemp?308-compact:0)+(emptyAir?311-compact:0)+(emptyRain?311-compact:0);
  const height = footer + 87 + 31+noticeHeight-saved;
  function emptyCard(c,y,title,source,unavailable){
    rect(c,20,y,400,compact,'#ffffff',18,S.border);
    text(c,title,36,y+30,15,S.ink,700);
    text(c,source+(unavailable?'数据源暂不可用':'数据源无当日预报'),404,y+29,11,S.muted,400,{align:'right',maxWidth:248});
  }
  function drawReport(c,headerInset,reservedNotice) {
  c.save();
  c.translate(headerInset,0);
  const headerWidth=headerInset?156:218;
  sunrise(c,20,17,17);
  text(c, morning || legacyAnalysis ? '亚历克斯 · 早安日报' : '亚历克斯 · 天气日报', 42, 30, 10.5, S.muted, 550);

  text(c, `${s.name}天气`, 20, 76, 30, S.ink, 750, { maxWidth: Math.min(210,headerWidth) });
  text(c, `${model.date.slice(5).replace('-', '.')} — ${model.nextDate.slice(5).replace('-', '.')}`, 20, 102, 10.5, S.muted, 500, { mono: true });
  text(c, `${model.dayLabels[0]} 00:00 — ${model.dayLabels[1]} 24:00 · 北京时间`, 20, 118, 10, S.muted);
  text(c, '天气来源 · ' + weatherSource, 20, 134, 10, S.muted, 500, { maxWidth: headerWidth });
  text(c, 'PM2.5 来源 · ' + airSource, 20, 148, 10, S.muted, 500, { maxWidth: headerWidth });

  c.restore();
  c.translate(0, 31);

  c.save();
  c.shadowColor='#0d2e3320'; c.shadowBlur=24; c.shadowOffsetY=9;
  rect(c,20,127,400,292,'#163948',20);
  c.restore();
  c.save();
  c.beginPath(); c.roundRect(20,127,400,292,20); c.clip();
  const hazeLevel = condition ? analysis.hazeLevel : undefined;
  weatherScene(c,20,127,400,161,condition?.icon,hazeLevel ?? 0);
  const fade=c.createLinearGradient(0,228,0,286);
  fade.addColorStop(0,'#16394800');fade.addColorStop(.7,'#163948a1');fade.addColorStop(1,'#163948');
  c.fillStyle=fade;c.fillRect(20,211,400,78);
  c.restore();
  const clarity = analysis.crystalSky && hazeLevel === 0 && [0,1].includes(condition.code)
    ? '水晶天' : HAZE_LABELS[hazeLevel] ?? '霾况未知';
  const note=typeof condition?.note==='string'&&/^[0-9\p{Script=Han}]{1,12}$/u.test(condition.note)?condition.note:'';
  const dayTitle = dayDate(model.date) + (note?'  /  ':'    /    ') + [condition?.label ?? '天气类型缺数据',note,clarity].filter(Boolean).join(' · ');
  text(c, dayTitle,40,164,13,'#e0efed',600,{maxWidth:218});
  const temperature = low === null ? '气温缺数据' : `${number(low)}°–${number(high)}°`;
  text(c,temperature,38,217,35,'#ffffff',700,{maxWidth:222});
  // The text describes the headline window. Daily totals and the chart retain their full axes.
  const from=Number.isInteger(condition?.fromHour)&&condition.fromHour>=0&&condition.fromHour<24?condition.fromHour:0;
  const period=from?String(from).padStart(2,'0')+'时起':firstDay;
  const windowRain=total(s.precipitationMm.slice(from,24));
  const rainNote = condition?.icon === 'freezing-rain' || note.includes('冻') ? `${firstDay}留意路面结冰`
    : condition?.icon.endsWith('thunderstorm') || note.includes('雷') ? `${firstDay}有雷暴，留意预警`
    : windowRain === null ? `${period}降水数据不完整`
    : windowRain > 0 || /雨/.test(note) ? `${period}有降水，出门记得带伞` : `${period}暂无明显降水`;
  const airNote = todayPeak === null ? 'PM2.5 数据暂缺' : `PM2.5 峰值 ${number(todayPeak)} μg/m³`;
  wrap(c, analysis.snowNotice ? airNote + '。' : `${rainNote}；${airNote}。`, 40, 263, 360, 12.5, '#e7f1ee', 18, 2);
  const [breeze,gust] = (weather?.windBrief?.[0] || '').split('·');
  const wind = breeze.trim() || '缺数据';
  [['降水', `${number(todayRain)} mm`], ['风', wind], ['湿度', range(s.humidityPct.slice(0, 24), '%')]].forEach(([label, value], i) => {
    const x = 40 + i * 122;
    rect(c, x, 284, 114, 57, '#244b59', 13); text(c, label, x + 10, 305, 10, '#a9c3c0');
    if (label === '风' && gust?.trim()) text(c,gust.trim(),x+104,305,9.5,'#c8dcd9',450,{align:'right',maxWidth:73});
    text(c, value, x + 10, 326, label === '风' ? 10.5 : 13, '#f7fbf9', 500, { mono: label !== '风', maxWidth: 96 });
  });
  dailyAdvice(c, analysis, firstDay);
  if(noticeHeight){
    rect(c,20,435,400,noticeHeight-12,'#fff1f1',16,'#ecc0c5');
    text(c,'全天清零原因',36,459,13,'#9e1e32',650);
    reasons.forEach((reason,i)=>text(c,reason,36,481+20*i,12,'#922036',500,{maxWidth:368}));
  }
  c.translate(0,reservedNotice);

  if(emptyTemp){
    emptyCard(c,435,'温度趋势','ECMWF IFS',inputs.weatherUnavailable);
    c.translate(0,compact-308);
  }else{
    card(c, 435, 308, '01', '温度趋势', weatherSource);
    text(c, `${firstDay}最低`, 36, 497, 10, '#7b8983'); text(c, `${firstDay}最高`, 128, 497, 10, '#7b8983');
    text(c, `${number(low)}°C`, 36, 523, 20, low === null ? S.muted : temperatureTextColor(low), 650, { mono: true });
    text(c, `${number(high)}°C`, 128, 523, 20, high === null ? S.muted : temperatureTextColor(high), 650, { mono: true });
    tempLegend(c); text(c, '气温 °C', 36, 553, 9.5, S.muted);
    const [minT, maxT] = limits(s.temperatureC), margin = Math.max(2, ((maxT ?? 0) - (minT ?? 0)) * 0.16);
    plot(c, { top: 557, height: 138, min: Math.floor(((minT ?? 0) - margin) / 5) * 5, max: Math.ceil(((maxT ?? 20) + margin) / 5) * 5,
      datasets: [{ label: '气温', data: points(s.temperatureC), borderColor: ({ chart }) => gradient(chart, TEMPERATURE_STOPS), backgroundColor: '#247b7210', fill: 'origin' }], plugins: [extrema('temperature')] });
    dates(c, model, 707);
    text(c, `${model.dayLabels[0]} ${range(today, '°C')}  /  ${model.dayLabels[1]} ${range(s.temperatureC.slice(24), '°C')}${s.temperatureC.includes(null) ? ' · 有数据缺失' : ''}`, 36, 729, 10, S.muted, 400, { maxWidth: 368 });
  }

  if(emptyAir){
    emptyCard(c,759,'空气质量',inputs.air ? airSource : inputs.airSources ?? 'CAMS / ECMWF',inputs.airUnavailable);
    c.translate(0,compact-311);
  }else{
    card(c, 759, 311, '02', '空气质量', airSource, '#9b4155');
    text(c, `PM2.5 · ${firstDay}峰值`, 36, 830, 12, S.muted);
    text(c, `${number(todayPeak)} μg/m³`, 404, 830, 20, pm25Band(todayPeak)?.lineColor || S.muted, 650, { mono: true, align: 'right' });
    airLegend(c, 847); text(c, 'PM2.5 μg/m³', 36, 891, 9.5, S.muted);
    const maxAir = limits(air.values)[1] || 20;
    plot(c, { top: 896, height: 129, min: 0, max: Math.max(20, Math.ceil(maxAir / 20) * 20),
      datasets: [{ label: 'PM2.5', data: points(air.values), borderColor: ({ chart }) => airGradient(chart), backgroundColor: '#9b41550b', fill: 'origin' }], plugins: [extrema('air')] });
    dates(c, model, 1036);
    text(c, `48 小时浓度 ${range(air.values, ' μg/m³')} · 浓度色阶，非综合 AQI${air.values.includes(null) ? ' · 有缺失' : ''}`, 36, 1056, 9.6, S.muted, 400, { maxWidth: 368 });
  }

  if(emptyRain){
    emptyCard(c,1086,'降水与云量','ECMWF IFS',inputs.weatherUnavailable);
    c.translate(0,compact-311);
  }else{
    card(c, 1086, 311, '03', '降水与云量', weatherSource);
    rect(c, 36, 1138, 368, 211, '#ffffff', 14, S.border);
    rect(c, 51, 1156, 15, 3, S.cloud, 1); text(c, '云量', 74, 1162, 11, '#6b6b6b');
    rect(c, 155, 1152, 6, 10, S.rain, 2); text(c, '降水概率', 169, 1162, 11, '#356f9f');
    text(c, '降水概率 %', 50, 1187, 9, '#356f9f'); text(c, '云量 %', 390, 1187, 9, '#707070', 400, { align: 'right' });
    plot(c, { top: 1191, height: 137, min: 0, max: 100, percent: true, dual: true,
      datasets: [
        { label: '云量', data: points(s.cloudCoverPct), yAxisID: 'yRight', borderColor: S.cloud, backgroundColor: S.cloudFill, fill: 'origin', borderWidth: 1.6, order: 2 },
        { type: 'bar', label: '降水概率', data: points(s.precipitationProbabilityPct, 0.5), yAxisID: 'y', backgroundColor: S.rain, borderWidth: 0, borderRadius: 1.3, barPercentage: 0.72, categoryPercentage: 1, order: 1 },
      ] });
    dates(c, model, 1341);
    text(c, `${model.dayLabels[0]}降水 ${number(todayRain)} mm  /  ${model.dayLabels[1]} ${number(tomorrowRain)} mm`, 36, 1371, 10, S.muted);
    text(c, `最高小时降水概率 ${number(limits(s.precipitationProbabilityPct)[1])}%${s.cloudCoverPct.includes(null) || s.precipitationProbabilityPct.includes(null) ? ' · 部分数据缺失' : ''}`, 36, 1387, 9.5, S.muted);
  }

  if (analysis) exercise(c, analysis, s.name, 1410);
  c.strokeStyle = S.border; c.lineWidth = 1; c.beginPath(); c.moveTo(20, footer); c.lineTo(420, footer); c.stroke();
  text(c, `气象：${weatherSource} · PM2.5：${airSource}`, 20, footer + 19, 9, S.muted, 400, { maxWidth: 400 });
  const fetched = Date.parse(s.fetchedAt), airFetched = Date.parse(air.fetchedAt);
  text(c, `数据获取：${s.name}${Number.isFinite(inputs.places?.[0]?.latitude) && Number.isFinite(inputs.places[0].longitude) ? '（'+inputs.places[0].latitude.toFixed(3)+', '+inputs.places[0].longitude.toFixed(3)+'）' : ''} ${Number.isFinite(fetched) ? localTime(fetched).slice(5).replace('T', ' ') : '未获取'} · 空气 ${Number.isFinite(airFetched) ? localTime(airFetched).slice(11) : '未获取'}`, 20, footer + 39, 9, '#7b8983');
  if(visualCrossing){
    const archived=Number.isFinite(archiveTime)?' · 凌晨预报存于昨晚 '+localTime(archiveTime).slice(11):'';
    text(c, '降水概率 ECMWF ENS / Open-Meteo'+archived, 20, footer + 58, 9, '#7b8983');
  }else{
    text(c, inputs.places?.some(p=>/^(osm-|landmark-)/.test(p.id)) ? '代表坐标 · 地名 © OpenStreetMap contributors / Wikimedia' : '模型预报 · 北京时间 UTC+8', 20, footer + 58, 9, S.muted, 400, { maxWidth: 400 });
  }
  if (analysis) text(c, (analysis.dailyDanger?'户外指数 · 全天清零':'户外指数 · 单时段取该时段分，全天取上下午平均分')+
    (analysis.warningPartial?' · 官方红色预警覆盖不完整':''), 20, footer + 76, 9, '#7b8983');
  }
  return {analysis,drawReport,height,noticeHeight};
}

export async function renderWeatherReportImage({ inputs, analysis, morning = false, second } = {}) {
  const columns=[reportColumn({inputs,analysis,morning})];
  if(second){
    if(second.inputs.date!==inputs.date)throw Error('MORNING_DATE_CITY_CHANGED');
    columns.push(reportColumn({...second,morning}));
  }
  // Share the 20-unit gutter. Both ink layers belong to the page, never clipped to a column.
  const stride=S.width-20, width=second?S.width+stride:S.width;
  const notice=Math.max(...columns.map(col=>col.noticeHeight));
  const height=Math.max(...columns.map(col=>col.height-col.noticeHeight))+notice;
  const scale=second?3:S.scale;
  const widthPx=Math.round(width*scale),heightPx=Math.round(height*scale);
  const glyphs=[];
  try {
    for(const col of columns)glyphs.push(await loadOutdoorGlyph(col.analysis));
    const buffer=await encodePngTiles({width:widthPx,height:heightPx,renderTile:(top,tileHeight)=>{
      const tile=createCanvas(widthPx,tileHeight),c=tile.getContext('2d');
      try {
        c.setTransform(scale,0,0,scale,0,-top);
        c.fillStyle=S.background;
        c.fillRect(0,0,width,height);
        if(glyphs[0]){
          if(second)c.drawImage(glyphs[0],212,-29,270,270);
          else c.drawImage(glyphs[0],224,-29,280,280);
        }
        if(glyphs[1])c.drawImage(glyphs[1],stride+224,-29,280,280);
        for(const [i,col] of columns.entries()){
          c.save();
          c.translate(i*stride,0);
          col.drawReport(c,i?54:0,notice);
          c.restore();
        }
        return c.getImageData(0,0,widthPx,tileHeight).data;
      } finally {tile.width=1;tile.height=1;}
    }});
    return {buffer,mimeType:'image/png'};
  } finally {for(const glyph of glyphs)await releaseOutdoorGlyph(glyph);}
}
