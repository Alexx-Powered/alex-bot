function traceScene(trace) {
  const scene = trace.scope === 'group' ? '群聊' : trace.scope === 'c2c' ? '私聊' : '请求';
  if (trace.transport === 'milky') return scene + ' · 小瘦鱼';
  if (trace.transport === 'official') return scene + ' · 官方 Bot';
  return scene;
}

function createMonitoring({ api, action }) {
  let monitoringInitialized = false,
    monitoringDirty = false,
    monitoringBusy = false;
  const stageNames = {
    core_queue: '消息排队',
    agent: '业务处理',
    worker_queue: 'Python排队',
    worker_startup: 'Python启动',
    worker_total: 'Python总耗时',
    router_setup: '路由初始化',
    router_model: '模型路由',
    chat_setup: '口吻初始化',
    chat_model: '聊天表达',
    memory: '记忆',
    tool: '工具查询',
    qq_send: 'QQ发送',
    warning_fetch: '获取官方预警',
    warning_area: '预警地区匹配',
    warning_render: '预警卡片绘制',
    fuzzy_qa: '模糊问答推理',
    fuzzy_source_lookup: '模糊问答查课表',
    weather_place_model: '地名补查选参',
    weather_place_search: '地名候选查询',
    morning_weather_prepare: '准备早间天气',
    morning_stars_prepare: '准备观星指数',
    morning_stars_delivery: '投递观星指数',
    morning_campus_prepare: '准备自习简报',
    morning_outdoor_index: '计算户外指数',
    morning_weather_delivery: '投递早间天气',
    morning_campus_delivery: '投递自习简报',
    weather_forecast_primary: '主预报接口',
    weather_metadata_primary: '主起报元数据',
    weather_forecast_backup: '备用预报接口',
    weather_metadata_backup: '备用起报元数据',
  };
  const scheduledTraceNames = {
    'morning.prepare': '早报准备',
    'morning.dispatch': '早报投递',
    'morning.preview': '早报预览',
    'morning.retry': '早报重试',
    weather_video: '天气视频',
    resolve_location: '地点解析',
    heavy_queue: '渲染资源排队',
    video_cache_hit: '视频缓存命中',
    video_prepare_worker: '渲染进程初始化',
    video_fetch_gdps: '获取 GDPS 云量',
    video_fetch_ifs: '读取 ECMWF 预报',
    video_fetch_gfs: '读取 GFS 备用预报',
    video_fetch_cams: '读取 CAMS 空气预报',
    video_fetch_forecast: '查询备用预报接口',
    video_fetch_satellite: '获取卫星观测',
    video_download_slowest: '最慢一次下载',
    video_decode_slowest: '最慢一次解码',
    video_render_frames: '绘图及帧写盘',
    video_encode_h264: 'H.264 编码',
    video_read_mp4: '读取成片',
    weather_fetch: '获取天气',
    air_fetch: '获取空气质量',
    weather_render: '天气绘图',
    radar_query: '雷达查询',
    qq_media_upload: 'QQ 媒体上传',
    qq_message_submit: 'QQ 消息提交',
  };
  const duration = (value) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? `${Math.round(value)} ms` : '—';
  async function refreshMonitoring({ force = false } = {}) {
    if (monitoringBusy) return;
    monitoringBusy = true;
    try {
      const state = await api('monitoring/status');
      if (!state?.ok) {
        $('monitoringState').textContent = descriptions[state?.code] || '监控状态暂不可用';
        return;
      }
      const config = state.config || {},
        telemetry = state.telemetry || {},
        remote = telemetry.langsmith || {};
      $('monitoringState').textContent =
        (config.configured ? 'LangSmith Key 已加密保存' : '尚未保存 LangSmith Key') +
        ' · ' +
        (config.enabled ? '远端监控已启用' : '仅本地耗时记录') +
        ' · ' +
        (remote.lastCode || '等待样本');
      if (
        force ||
        (!monitoringInitialized &&
          !monitoringDirty &&
          !document.querySelector('#monitoringConfig:focus-within'))
      ) {
        $('monitoringEnabled').checked = config.enabled === true;
        $('monitoringProject').value = config.project || 'alex-bot';
        $('monitoringEndpoint').value = config.endpoint || 'https://api.smith.langchain.com';
        $('monitoringWorkspace').value = config.workspaceId || '';
        monitoringInitialized = true;
      }
      const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
      const summary = telemetry.summary || {};
      $('monitoringCounters').textContent =
        `远端已发送 ${count(remote.sent)} · 待发送 ${count(remote.pending)} · 已丢弃 ${count(remote.dropped)}；业务样本 ${count(summary.count)} · 耗时中位数 ${duration(summary.medianMs)} · P95 ${duration(summary.p95Ms)}（不计监控自检）。监控发送失败不会阻塞QQ回复。`;
      const recent = Array.isArray(telemetry.recent) ? telemetry.recent.slice(0, 10) : [];
      const container = $('monitoringRecent');
      container.replaceChildren();
      if (!recent.length) {
        const p = document.createElement('p');
        p.className = 'help';
        p.textContent = '暂无耗时样本，收到下一条QQ请求后更新。';
        container.append(p);
        return;
      }
      const table = document.createElement('table'),
        head = document.createElement('thead'),
        heading = document.createElement('tr');
      for (const label of ['时间', '场景', '总耗时', '分段']) {
        const th = document.createElement('th');
        th.textContent = label;
        heading.append(th);
      }
      head.append(heading);
      table.append(head);
      const body = document.createElement('tbody');
      for (const trace of recent) {
        const row = document.createElement('tr'),
          stamp = new Date(trace.at);
        const stages = Array.isArray(trace.stages) ? trace.stages.slice(0, 64) : [];
        const scene = Object.hasOwn(scheduledTraceNames, trace.operation)
          ? scheduledTraceNames[trace.operation]
          : trace.synthetic === true
            ? '监控自检'
            : traceScene(trace);
        const values = [
          Number.isFinite(stamp.getTime()) ? stamp.toLocaleTimeString('zh-CN', { hour12: false }) : '—',
          scene,
          duration(trace.totalMs),
          stages.map((stage) => `${stageNames[stage.name] || '其他'} ${duration(stage.ms)}`).join(' / '),
        ];
        for (const value of values) {
          const cell = document.createElement('td');
          cell.textContent = value;
          row.append(cell);
        }
        body.append(row);
      }
      table.append(body);
      container.append(table);
    } catch {
      $('monitoringState').textContent = '监控状态暂不可用';
    } finally {
      monitoringBusy = false;
    }
  }
  $('monitoringConfig').addEventListener('input', () => {
    monitoringDirty = true;
  });
  $('monitoringConfig').addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = {
      enabled: $('monitoringEnabled').checked,
      project: $('monitoringProject').value.trim(),
      endpoint: $('monitoringEndpoint').value,
      workspaceId: $('monitoringWorkspace').value.trim(),
    };
    if ($('monitoringKey').value.trim()) value.apiKey = $('monitoringKey').value.trim();
    $('monitoringKey').value = '';
    const result = await action('monitoring/config', value);
    if (result?.ok) {
      monitoringDirty = false;
      await refreshMonitoring({ force: true });
    }
  });
  $('monitoringRefresh').onclick = () => refreshMonitoring();
  $('monitoringTest').onclick = async () => {
    await action('monitoring/test', {});
    await refreshMonitoring();
  };
  return refreshMonitoring;
}
