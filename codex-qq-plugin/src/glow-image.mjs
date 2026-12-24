import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodePngTiles } from './png-strips.mjs';
import { sunrise } from './report-art.mjs';
const dir = (s) => fileURLToPath(new URL('../data/glow/' + s, import.meta.url));
const read = (s) => JSON.parse(readFileSync(dir(s), 'utf8'));
const fonts =
  process.platform === 'win32'
    ? ['C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/msyhbd.ttc']
    : [
        '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
        '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
      ];
fonts.forEach((file, i) => {
  if (existsSync(file)) GlobalFonts.registerFromPath(file, i ? 'GlowBold' : 'GlowCN');
});
GlobalFonts.registerFromPath(
  fileURLToPath(new URL('../public/weather-report/GeistMono.ttf', import.meta.url)),
  'GlowMono',
);
const N = 2160;
async function encode(canvas, c) {
  const png = await encodePngTiles({
    width: N,
    height: N,
    renderTile: (top, h) => c.getImageData(0, top, N, h).data,
  });
  const result = png.length > 5 * 1024 * 1024 ? canvas.toBuffer('image/jpeg', 94) : png;
  canvas.width = 1;
  canvas.height = 1;
  if (result.length > 5 * 1024 * 1024) throw Error('GLOW_SIZE');
  return result;
}
const font = (w, mono) => (mono ? 'GlowMono, GlowCN' : w >= 600 ? 'GlowBold, GlowCN' : 'GlowCN');
const scale = [
  [0, '#ffebb0'],
  [0.28, '#ffd34d'],
  [0.52, '#ffa62b'],
  [0.7, '#f4652f'],
  [0.86, '#d62e1f'],
  [1, '#a50d0d'],
];
const placements = {
  bj: {
    北京: 'T',
    天津: 'R',
    唐山: 'R',
    承德: 'R',
    廊坊: 'L',
    乌兰察布: 'R',
    张家口: 'R',
    大同: 'R',
    保定: 'R',
    秦皇岛: 'R',
    石家庄: 'R',
    太原: 'T',
    朔州: 'R',
    忻州: 'R',
    晋中: 'B',
    阳泉: 'T',
    衡水: 'R',
    沧州: 'R',
    德州: 'R',
  },
  tj: {
    天津: 'T',
    北京: 'L',
    廊坊: 'L',
    保定: 'L',
    大同: 'R',
    秦皇岛: 'R',
    唐山: 'R',
    石家庄: 'R',
    沧州: 'R',
    衡水: 'L',
    阳泉: 'B',
    邢台: 'R',
    济南: 'L',
    淄博: 'B',
    德州: 'L',
    潍坊: 'R',
    滨州: 'B',
    东营: 'T',
    烟台: 'L',
  },
};
function floatingKey(c, x, y, width, height) {
  c.save();
  c.shadowColor = '#04192e45'; c.shadowBlur = 10; c.shadowOffsetY = 4;
  c.fillStyle = '#061b2abb'; c.strokeStyle = '#ffffff44'; c.lineWidth = .7;
  c.beginPath(); c.roundRect(x, y, width, height, 15); c.fill(); c.stroke();
  c.restore();
}

async function wide(v) {
  v = { ...v, ...read(v.base + '-wide.json') };
  const N = 2160,
    canvas = createCanvas(N, N),
    c = canvas.getContext('2d'),
    factor = N / 720;
  c.scale(factor, factor);
  const [ground, layer, lines] = await Promise.all(
    ['base-' + v.base + '.png', null, 'lines-' + v.base + '.png'].map((f) =>
      loadImage(f ? dir(f) : Buffer.from(v.overlay, 'base64')),
    ),
  );
  if (layer.width !== 880 || layer.height !== 640 || ground.width !== N || lines.width !== N)
    throw Error('BAD_SOURCE_SHAPE');
  const [x, y, w, h] = v.crop;
  c.drawImage(ground, 0, 0, 720, 720);
  c.save();
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.globalAlpha = 0.78;
  // Use the page's exact extent and opacity. The additional pixels are the map and text resolution only.
  c.drawImage(layer, x, y, w, h, 0, 0, 720, 720);
  c.restore();
  c.drawImage(lines, 0, 0, 720, 720);
  const grad = c.createLinearGradient(0, 0, 0, 720);
  for (const [p, a] of [
    [0, .82], [.11, .48], [.23, 0], [.65, 0], [.77, .12], [.88, .42], [1, .81],
  ])
    grad.addColorStop(p, 'rgba(6,23,36,' + a + ')');
  c.fillStyle = grad;
  c.fillRect(0, 0, 720, 720);

  function label(s, x, y, size, options = {}) {
    const { color = '#fff', weight = 400, mono = false, align = 'left', outline = 0, shadow = 0 } = options;
    c.save();
    c.font = weight + ' ' + size + 'px ' + font(weight, mono);
    c.textAlign = align;
    c.textBaseline = 'alphabetic';
    c.lineJoin = 'round';
    if (shadow) {
      c.shadowColor = '#000000b0';
      c.shadowOffsetY = 1.5 * factor;
      c.shadowBlur = shadow * factor;
    }
    if (outline) {
      c.strokeStyle = '#0b1f2bcd';
      c.lineWidth = outline * 2;
      c.strokeText(s, x, y);
      c.shadowColor = 'transparent';
    }
    c.fillStyle = color;
    c.fillText(s, x, y);
    const sw = c.measureText(s).width;
    const left = align === 'center' ? x - sw / 2 : align === 'right' ? x - sw : x;
    if (left < 3 || left + sw > 717) throw Error('LABEL_OVERFLOW ' + s + ' ' + left);
    c.restore();
    return [left, y - size, left + sw, y + size * 0.18];
  }
  function disk(x, y, r, fill, stroke, width = 1) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    if (fill) {
      c.fillStyle = fill;
      c.fill();
    }
    if (stroke) {
      c.lineWidth = width;
      c.strokeStyle = stroke;
      c.stroke();
    }
  }
  function line(x, y, a, b, style, width) {
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(a, b);
    c.lineCap = 'round';
    c.lineWidth = width;
    c.strokeStyle = style;
    c.stroke();
  }
  function sunsetIcon(x, y, r) {
    c.save();
    c.translate(x, y);
    c.scale(r / 16, r / 16);
    const tone = '#ffce77';
    for (let i = 0; i <= 6; i++) {
      const ang = (Math.PI * i) / 6;
      line(-Math.cos(ang) * 13, -Math.sin(ang) * 13, -Math.cos(ang) * 16, -Math.sin(ang) * 16, tone, 1.7);
    }
    const fill = c.createLinearGradient(0, -10, 0, 2);
    fill.addColorStop(0, '#ffe99d');
    fill.addColorStop(1, '#ff9951');
    c.fillStyle = fill;
    c.beginPath();
    c.arc(0, 0, 10, Math.PI, Math.PI * 2);
    c.fill();
    line(-17, 3, 17, 3, '#fee2a1', 1.8);
    line(-10, 7, 10, 7, '#ffb36e', 1.6);
    line(-4, 11, 4, 11, '#ff9659', 1.5);
    c.restore();
  }
  const seats = v.seats.map((s) => ({ ...s, name: s.name.replace(/市$/, '') }));
  if (!seats.some((s) => s.name === v.city)) throw Error('NO_FOCUS');
  const infoBoxes = [];
  for (const s of seats) {
    const major = s.name === v.city;
    const other = ['天津', '北京', '太原', '石家庄', '济南'].includes(s.name);
    const size = major ? 25 : other ? 19.5 : 17.4;
    const r = major ? 7 : other ? 3.7 : 3;
    const dir = placements[v.base][s.name] || 'R';
    if (major) {
      disk(s.x, s.y, 15, '#03283949', '#ffffffb3', 1.35);
      disk(s.x, s.y, 9.5, 'white', '#132a35', 1.8);
      disk(s.x, s.y, 4.6, '#122f3e');
    } else disk(s.x, s.y, r, '#fff', '#112635', 1.25);
    const [dx, dy, align] = {
      T: [0, major ? -22 : -10, 'center'],
      B: [0, size + 7, 'center'],
      L: [-8, size * 0.36, 'right'],
      R: [8, size * 0.36, 'left'],
    }[dir];
    const rect = label(s.name, s.x + dx, s.y + dy, size, {
      align,
      weight: major || other ? 700 : 500,
      outline: major ? 2.4 : 1.65,
      shadow: 2,
    });
    infoBoxes.push({ name: s.name, rect });
  }
  label('渤 海', v.water.x, v.water.y + 5, 17, {
    align: 'center',
    color: '#cbf2ff',
    outline: 1.4,
    shadow: 1,
  });
  const bound = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  for (let i = 0; i < infoBoxes.length; i++)
    for (let j = 0; j < i; j++)
      if (bound(infoBoxes[i].rect, infoBoxes[j].rect))
        throw Error('COLLISION ' + infoBoxes[i].name + ' ' + infoBoxes[j].name);
  label(v.city + ' · ' + v.kind + (v.past ? '回看' : '预报'), 28, 60, 37, { weight: 700, shadow: 4 });
  const d = v.date.replaceAll('-', '.');
  label(d + '   ' + v.weekday + '   ·   北京时间', 30, 94, 17.5, {
    color: '#e0edf4',
    weight: 500,
    shadow: 3,
  });
  sunsetIcon(541, 53, 24);
  label(v.time, 691, 61, 36, { align: 'right', weight: 640, mono: true, color: '#fff4d7', shadow: 3 });
  label(v.areaName + ' ' + v.event + '  ·  ' + v.bearing + ' ' + v.azimuth + '°', 692, 94, 16.5, {
    align: 'right',
    color: '#f8f0db',
    shadow: 3,
  });

  floatingKey(c, 13, 560, 694, 69);
  const legend = c.createLinearGradient(28, 0, 692, 0);
  scale.forEach(([p, color]) => legend.addColorStop(p, color));
  c.fillStyle = legend;
  c.beginPath();
  c.roundRect(28, 576, 664, 11, 3);
  c.fill();
  ['微微烧', '小烧', '小到中烧', '中到大烧', '大烧'].forEach((t, i) =>
    label(t, 28 + 166 * i, 612, 16, {
      align: i === 0 ? 'left' : i === 4 ? 'right' : 'center',
      color: '#f5f8fa',
      weight: 500,
    }),
  );
  line(28, 631, 692, 631, '#ffffff38', 0.9);
  label('光候 FotoPlan  ·  ' + v.kind + '分布（粗网格）', 28, 661, 18, { weight: 700 });
  label('更新于 ' + v.update, 692, 661, 17, { align: 'right', color: '#edf6f8', weight: 500 });
  label('底图  Natural Earth · geoBoundaries · CTAmap    地形  Mapzen / USGS · NOAA', 28, 693, 13, {
    color: '#b0c6d0',
  });
  return encode(canvas, c);
}
const far = {
  bj: {
    东城区: [377, 493],
    西城区: [302, 481],
    朝阳区: [397, 450],
    海淀区: [295, 427],
    石景山区: [237, 472],
    门头沟区: [165, 431],
    丰台区: [290, 511],
    通州区: [441, 522],
  },
  tj: {
    红桥区: [175, 403],
    河北区: [395, 406],
    南开区: [159, 439],
    和平区: [162, 475],
    河东区: [459, 421],
    河西区: [436, 472],
    东丽区: [524, 458],
    北辰区: [282, 376],
    西青区: [252, 493],
    津南区: [353, 507],
    滨海新区: [448, 544],
  },
};
// Interior label anchors for the two narrow districts. Leaders are reserved for external labels.
const insideLabels = { 怀柔区: [403, 146], 延庆区: [306, 236] };
const levels = ['微微烧', '小烧', '小到中烧', '中到大烧', '大烧'];
const colors = ['#ffebb0', '#ffd34d', '#ffa62b', '#f4652f', '#d62e1f', '#a50d0d'];
function text(c, str, x, y, px, w = 400, color = 'white', align = 'left', outline = 0) {
  c.save();
  c.font = w + ' ' + px + 'px ' + (w >= 600 ? 'GlowBold' : 'GlowCN');
  c.textAlign = align;
  c.lineJoin = 'round';
  c.fillStyle = color;
  if (outline) {
    c.shadowColor = '#061c31b0';
    c.shadowBlur = 4;
    c.lineWidth = outline * 2;
    c.strokeStyle = '#0e1e2bde';
    c.strokeText(str, x, y);
    c.shadowColor = 'transparent';
  }
  c.fillText(str, x, y);
  const width = c.measureText(str).width,
    start = x - (align === 'center' ? width * 0.5 : align === 'right' ? width : 0);
  if (start < 1 || start + width > 719) throw Error('TEXT_OUTSIDE ' + str);
  c.restore();
  return [start, y - px, start + width, y + px * 0.19];
}
function circle(c, x, y, r, bg, edge, sz = 1.3) {
  c.beginPath();
  c.arc(x, y, r, 0, 2 * Math.PI);
  if (bg) {
    c.fillStyle = bg;
    c.fill();
  }
  if (edge) {
    c.lineWidth = sz;
    c.strokeStyle = edge;
    c.stroke();
  }
}
function stroke(c, p, q, color, size) {
  c.beginPath();
  c.moveTo(...p);
  c.lineTo(...q);
  c.lineCap = 'round';
  c.strokeStyle = color;
  c.lineWidth = size;
  c.stroke();
}
function pathFor(c, f) {
  c.beginPath();
  for (const poly of f.polygons)
    for (const ring of poly) {
      c.moveTo(...ring[0]);
      for (const p of ring.slice(1)) c.lineTo(...p);
      c.closePath();
    }
}
function fillPoly(c, f) {
  pathFor(c, f);
  c.fill('evenodd');
}
const focusColor = '#62fbf0';
function focusArea(c, f) {
  // The inside retains the same forecast colours. A dark keyline separates
  // the cyan selection from both the ramp and the municipal outline.
  c.save();
  pathFor(c, f);
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.strokeStyle = '#052435ec';
  c.lineWidth = 5.6;
  c.stroke();
  c.save();
  c.clip('evenodd');
  c.strokeStyle = '#6ffef9';
  c.lineWidth = 2.7;
  c.shadowColor = '#24f1f8aa';
  c.shadowBlur = 17;
  c.stroke();
  c.restore();
  c.strokeStyle = focusColor;
  c.lineWidth = 3;
  c.stroke();
  c.restore();
}
async function closeup(d) {
  const { base: code, kind: event, mode } = d;
  const key = code + '-' + event;
  const meta = read(code + '-projection.json'),
    obs = d[mode],
    heat = mode === 'map',
    evening = event === '晚霞';
  const p = await Promise.all(
    [code + '-relief.png', code + '-ground.png', code + '-mask.png'].map((x) => loadImage(dir(x))),
  );
  if (heat) p.push(await loadImage(Buffer.from(d.overlay, 'base64')));
  const scene = createCanvas(N, N),
    c = scene.getContext('2d'),
    buf = createCanvas(N, N),
    b = buf.getContext('2d');
  c.scale(3, 3);
  b.scale(3, 3);
  c.drawImage(p[0], 0, 0, 720, 720);
  // Render the whole forecast viewport for context. Only the city mask
  // used by the detector determines eligibility, never a nearby peak.
  if (heat) {
    c.save();
    c.imageSmoothingQuality = 'high';
    c.globalAlpha = 0.78;
    c.drawImage(p[3], ...d.map.crop, 0, 0, 720, 720);
    c.restore();
  }
  c.fillStyle = heat ? '#071b2d49' : '#071b2d52';
  c.fillRect(0, 0, 720, 720);
  b.drawImage(p[2], 0, 0, 720, 720);
  const ma = b.getImageData(0, 0, N, N);
  for (let i = 0; i < ma.data.length; i += 4) ma.data[i + 3] = ma.data[i];
  b.putImageData(ma, 0, 0);
  b.globalCompositeOperation = 'source-in';
  b.drawImage(p[0], 0, 0, 720, 720);
  b.globalCompositeOperation = 'source-atop';
  if (heat) {
    b.globalAlpha = 0.78;
    b.imageSmoothingQuality = 'high';
    b.drawImage(p[3], ...d.map.crop, 0, 0, 720, 720);
    b.globalAlpha = 1;
  } else {
    b.globalAlpha = 0.8;
    for (const f of meta.features) {
      const row = d.rows.find((r) => r.code === f.code);
      const color = ['#ffebb0', '#ffd34d', '#ff9d29', '#ee542a', '#ad1516'][levels.indexOf(row.grade)];
      if (color) {
        b.fillStyle = color;
        fillPoly(b, f);
      }
    }
    b.globalAlpha = 1;
  }
  c.drawImage(buf, 0, 0, 720, 720);
  buf.width = 1;
  buf.height = 1;
  c.drawImage(p[1], 0, 0, 720, 720);
  c.beginPath();
  for (const [a, b] of meta.edges) {
    c.moveTo(...a);
    c.lineTo(...b);
  }
  c.lineJoin = 'round';
  c.strokeStyle = '#0a263c75';
  c.lineWidth = 1.85;
  c.stroke();
  c.strokeStyle = '#e4f1ffb8';
  c.lineWidth = 0.85;
  c.stroke();
  const gr = c.createLinearGradient(0, 0, 0, 720);
  for (const [t, alpha] of [
    [0, 0.98],
    [0.07, 0.72],
    [0.125, 0.08],
    [0.18, 0],
    [0.82, 0],
    [0.885, 0.12],
    [0.907, heat ? 0.84 : 0.33],
    [1, heat ? 0.99 : 0.81],
  ])
    gr.addColorStop(t, 'rgba(5,21,34,' + alpha + ')');
  c.fillStyle = gr;
  c.fillRect(0, 0, 720, 720);
  const boxes = [];
  const marked = (f) => obs.names.includes(f.name);
  const selected = meta.features.filter(marked);
  if (selected.length !== obs.names.length) throw Error('UNKNOWN_HIGHLIGHT_DISTRICT');
  for (const f of selected) focusArea(c, f);
  for (const pt of meta.neighbors) {
    circle(c, pt.x, pt.y, 2.7, '#e4f0f7', '#102a39', 1.1);
    const box = text(c, pt.name, pt.x + 6, pt.y + 4.6, 14, 400, '#e4f0f7', 'left', 1.3);
    boxes.push([pt.name, box]);
  }
  const anchors = meta.features.map((f) => {
    const [x, y] = insideLabels[f.name] || f.position,
      loc = far[code][f.name] || [x, y],
      dx = loc[0] - x,
      dy = loc[1] - y;
    const off = Math.hypot(dx, dy);
    const strong = marked(f);
    const px = strong && off <= 19 ? 21 : off > 20 ? 15.5 : 18;
    return { f, x, y, u: loc[0], v: loc[1], px, off, dx, dy, strong };
  });
  for (const { f, x, y, u, v, px, off, dx, dy } of anchors) {
    if (off <= 19) continue;
    const width = px * f.name.length * 0.5;
    const q = [u - (dx > 0 ? 1 : -1) * (width + 4), v];
    if (Math.hypot(q[0] - x, q[1] - y) < 5) continue;
    stroke(c, [x, y], q, '#102733c5', 2.75);
    stroke(c, [x, y], q, '#d5eff1', 1.15);
    circle(c, x, y, 2.35, '#fff', '#203749', 1);
  }
  for (const { f, x, y, u, v, px, off, strong } of anchors) {
    if (strong) {
      const width = f.name.length * px + 18;
      c.fillStyle = '#062837fa';
      c.strokeStyle = focusColor;
      c.lineWidth = 1.45;
      c.beginPath();
      c.roundRect(u - width / 2, v - 16, width, 32, 8);
      c.fill();
      c.stroke();
    }
    const box = text(
      c,
      f.name,
      u,
      v + px * 0.36,
      px,
      strong ? 700 : 500,
      strong ? '#e1fffc' : 'white',
      'center',
      strong ? 0 : 1.55,
    );
    boxes.push([f.name, box]);
  }
  if (heat)
    for (const { x, y } of obs.markers) {
      circle(c, x, y, 11, '#10253380', '#fff', 1.6);
      circle(c, x, y, 5.9, '#fff', '#0f2830', 1.85);
    }
  if (meta.extraWater.length) {
    const [x, y] = meta.extraWater[0][1];
    text(c, '渤 海', x, y, 16, 500, '#c6e9fe', 'center', 1);
  }
  for (let i = 0; i < boxes.length; i++)
    for (let j = 0; j < i; j++) {
      const a = boxes[i][1],
        b = boxes[j][1];
      if (a[0] < b[2] + 3 && a[2] + 3 > b[0] && a[1] < b[3] + 2 && a[3] + 2 > b[1])
        throw Error('overlap ' + key + ' ' + mode + ' ' + boxes[i][0] + ' ' + boxes[j][0]);
    }
  const name = obs.names.length > 2 ? obs.names.length + ' 区并列' : obs.names.join('、');
  if (heat) sunrise(c, 23, 17, 52, '#92f4db', '#ffb456');
  text(c, d.city + ' · ' + d.kind + (d.past ? '回看' : '预报'), heat ? 88 : 22, 40, 30, 700, 'white', 'left', 0.95);
  text(c, d.day.replaceAll('-', '.') + '   ·   北京时间', heat ? 89 : 23, 66, 15, 400, '#d7e7ee');
  const top = d.rows.find((r) => r.name === obs.names[0]);
  const title = obs.grade ? name + '  ' + obs.grade : '暂无明确高值区';
  text(c, title, 697, 37, title.length > 11 ? 22 : 23.5, 700, '#fff2cd', 'right', 0.95);
  const sub = heat
    ? top
      ? (d.modelEstimate ? '双模式估算   ·   ' : '按图例估读   ·   ') + (evening ? '日落 ' : '日出 ') + top.at
      : '图层未显示清晰的着色区域'
    : '最高指数 ' +
      obs.score +
      (d.modelEstimate ? ' 分   ·   ' : '%   ·   ') +
      (obs.names.length > 1 ? '并列 ' + obs.names.length + ' 区' : '全市 16 区');
  text(c, sub, 697, 64, 15, 400, '#e3eef6', 'right');
  if (heat) {
    const scale = c.createLinearGradient(22, 0, 698, 0);
    [0, 0.28, 0.52, 0.7, 0.86, 1].forEach((t, i) => scale.addColorStop(t, colors[i]));
    c.fillStyle = scale;
    c.beginPath();
    c.roundRect(22, 654, 676, 9, 3);
    c.fill();
    levels.forEach((s, i) =>
      text(c, s, 22 + 169 * i, 683, 15.2, 500, 'white', i === 0 ? 'left' : i === 4 ? 'right' : 'center'),
    );
  } else {
    floatingKey(c, 11, 641, 698, 52);
    ['无火烧云', ...levels].forEach((s, i) => {
      c.fillStyle = ['#204153', '#ffebb0', '#ffd34d', '#ff9d29', '#ee542a', '#ad1516'][i];
      c.fillRect(22 + i * 113, 654, 111, 9);
      text(c, s, 77 + i * 113, 683, 15.2, 500, 'white', 'center');
    });
  }
  const source = d.modelEstimate
    ? 'Open-Meteo  ·  ECMWF IFS + NOAA GFS  ·  双模式估算'
    : heat
      ? '光候 FotoPlan  ·  粗网格  ' + d.map.updated + ' 更新'
      : '光候 FotoPlan  ·  分区指数' + (d.cached ? '  ·  含缓存' : '');
  text(c, source, 22, 708, 12.8, 500, '#d4e2eb');
  text(c, '区划  DataV   ·   地形  Mapzen / USGS', 698, 708, 12.2, 400, '#bacfdd', 'right');

  return encode(scene, c);
}

// Keep large canvas allocations out of the long-running gateway.
const input = JSON.parse(readFileSync(0, 'utf8'));
if (!['bj', 'tj'].includes(input.base)) throw Error('GLOW_AREA');
process.stdout.write(await (input.mode === 'wide' ? wide(input) : closeup(input)));
