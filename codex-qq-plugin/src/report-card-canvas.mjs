// Geometry, palette and typography shared by weather-width reports.
import {GlobalFonts} from '@napi-rs/canvas';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {CHINESE_FONT} from './render-fonts.mjs';

const noto = ['C:/Windows/Fonts/NotoSansSC-VF.ttf', '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'].find(existsSync);
if (noto) GlobalFonts.registerFromPath(noto, 'Weather Noto');
GlobalFonts.registerFromPath(fileURLToPath(new URL('../public/weather-report/GeistMono.ttf', import.meta.url)), 'Weather Mono');
export const FONT = noto ? 'Weather Noto' : CHINESE_FONT, MONO = `Weather Mono, ${FONT}`;
export const WEATHER_REPORT_STYLE = Object.freeze({
  width: 440, scale: 3 * Math.SQRT2, background: '#f4f6f3', ink: '#142a32', muted: '#66766f',
  border: '#e0e8e3', cloud: '#b8b8b8', cloudFill: '#e8e8e8', rain: '#3986c8',
});
const S = WEATHER_REPORT_STYLE;

export const CLAUDE_CARD = Object.freeze({
  heroFrom: '#e8aa8e', heroTo: '#d97757', heroInk: '#30251f', heroMuted: '#30251f', mini: '#ffffff36',
});

export function text(c, value, x, y, size = 11, color = S.ink, weight = 400, { mono = false, align = 'left', maxWidth } = {}) {
  c.save(); c.font = `${weight} ${size}px ${mono ? MONO : FONT}`; c.fillStyle = color; c.textAlign = align;
  c.fillText(String(value), x, y, maxWidth); c.restore();
}
export function rect(c, x, y, w, h, color, radius = 17, stroke) {
  c.save(); c.beginPath(); c.roundRect(x, y, w, h, radius); c.fillStyle = color; c.fill();
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1; c.stroke(); } c.restore();
}
export function card(c, y, h, index, title, source, color = '#2b7a78') {
  rect(c, 20, y, 400, h, '#ffffff', 18, S.border);
  text(c, index, 36, y + 30, 11, color, 500, { mono: true });
  text(c, title, 58, y + 32, 17, S.ink, 700);
  text(c, source, 404, y + 30, 8.5, '#7b8983', 400, { mono: true, align: 'right', maxWidth: 140 });
}
