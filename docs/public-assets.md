# 展示图与素材来源

本页样例于 2026-12-24 至 26 日用新版渲染器输出。天气与服务状态沿用下列历史资料，图中时间对应原查询或预报的有效时段。控制台和帮助图使用虚构群配置，自习简报使用模拟课表。正文节选均可在仓库首页展开查看完整图。

| 展示图 | 样例说明 |
| --- | --- |
| 双地点早报 | 2026-12-26 生成。北京使用晴天模拟样本，广州使用 2026-11-03 的历史天气与空气质量样本，两地并排图仅用于演示。昆明与珠峰大本营使用 2026-12-14 的观星存档回算。首页节选取自这两张完整长图的顶部 |
| 观星指数订阅与北京预报 | 使用 2026-12-21 的北京预报存档回算月光影响和当晚观星指数。控制台截图使用同一张图和虚构群配置，08:10 为演示时间，未向 QQ 投递 |
| 珠峰大本营与北航沙河校区观星指数 | 使用 2026-12-14 北京时间 13:38 和 14:21 的预报存档回算月光和推荐时段。北航样例按当日高德搜索结果回放，保留第一项有效坐标及正式校名 |
| 昆明与延庆的观星指数 | 使用 2026-12-14 的预报存档回算，分别为 75 分和 23 分。底色随综合等级变化，云层依据天气绘制，月光强时减少暗星。未取得的观测项在图中标明 |
| 整夜云图 | 2026-12-14 珠峰大本营预报。对从天文昏影终到晨光始的预报网格按覆盖时间求平均，中心画面为 100 × 100 公里 |
| 延庆光污染地图 | 2026-12-13 出图，采用 David Lorenz 2025 年度天顶亮度模型，约 1 公里网格 |
| 北京晚霞与天津朝霞 | 2026-12-13 光候当日图层。北京示例用同一日资料对照广域图、地图最强点和区县指数。订阅截图为历史资料回放，未向实际群投递 |
| 三号楼自习指南 | 使用模拟课表，通过项目排课算法和简报渲染器生成。图中日期、空闲时段和教室推荐仅供演示 |
| 群聊反馈、群排序与账号设置 | 2026-12-24 离线加载正式控制台，复用演示数据。群名、成员、编号、连接状态、订阅及反馈均为虚构。排序 GIF 由同一次实际拖动的界面截图组成 |
| 定时提醒 | 以模拟会话和时间生成单次提醒的确认文本，未创建真实任务 |
| PM2.5 小时观测对照 | 按[全国站点 2026-12-12 小时数据](https://quotsoft.net/air/data/china_sites_20261212.csv)及项目站点归属表计算。14 时北京最高有效值来自 3674A，海淀区最高有效值来自 1007A |
| 广州天气、早报与空气质量 | 2026-11-03 至 11-04 的 [ECMWF IFS 历史预报](https://open-meteo.com/en/docs/historical-forecast-api)与 [CAMS Global 空气预报](https://open-meteo.com/en/docs/air-quality-api)重新出图。PM2.5 在 11 月 3 日 23:00 达到两日峰值 81.7 µg/m³ |
| 五档通透度 | 2026 年北京 5 月 7 日、保定 10 月 21 日、武汉 10 月 8 日、北京 12 月 12 日和郑州 1 月 25 日的历史预报。北京冬季样例按同一 48 小时平均值选用了 [NOAA GEFS-Aerosols](https://noaa-gefs-pds.s3.amazonaws.com/) 的 PM2.5，颗粒物比例用同一时刻的 CAMS 数据计算 |
| 18 种天气主卡 | 使用模拟气象数据，由正式天气报告程序生成。总览与分组内完整报告一一对应，仅作版式和天气类型展示 |
| 南京多区预警 | 2026-12-25 用新版预警主卡渲染 3 份模拟通告，展示同轮汇总与升级。仅作演示 |
| 冈仁波齐转山 | 2026-12-24 10:30（北京时间）生成。两条路线使用同一批 ECMWF 预报，夜温为住宿点附近 20:00 至次日 08:00 的室外最低温。展示图保留当时的闭园提示 |
| 武功山徒步天气 | 2026-11-07 23:06（北京时间）查询的三日沿线客栈方案。摘要下展开完整温度、云量、降水与夜间住宿图 |
| 桦皮岭 10 米风场 | ECMWF IFS，2026-11-30 16:00 至 12-02 15:00 |
| 桦皮岭云量和降水 | 云量来自 ECMWF IFS，降水来自 NOAA GFS。两段均为 2026-11-27 00:00 至 11-28 23:00 |
| 桃源仙谷气温 | ECMWF IFS，2026-12-02 00:00 至 23:00 |
| 华北 PM2.5 | CAMS 全球预报，2026-12-24 12:00 至 12-26 11:00 |
| 桦皮岭卫星云图 | 日本气象厅葵花卫星 B13 红外观测，2026-12-01 17:00 至 23:00 |
| 五家 AI 服务状态 | 2026-11-06 10:45（北京时间）官方查询快照。主卡片节选下可逐家展开完整报告 |
| 帮助图 | 使用演示群名与开关配置，不含真实成员或账户凭据 |

观星用到的天气和空气预报由 [Open-Meteo](https://open-meteo.com/) 提供，云量参考 ECMWF IFS 和 NOAA GFS，大气透明度参考 CAMS 等数据，视宁度来自 [7Timer! ASTRO](https://www.7timer.info/doc.php?lang=en)。月相、月亮高度与升落时刻由 [Astronomy Engine](https://github.com/cosinekitty/astronomy) 在本地计算。参考 [Krisciunas 与 Schaefer 的月光散射模型](https://articles.adsabs.harvard.edu/pdf/1991PASP..103.1033K) 估计相对增亮。评分转换和推荐时段由项目计算，月光权重尚未经过现场校准。光污染与波特尔参考等级单独展示，使用 [David Lorenz 夜空亮度图集](https://djlorenz.github.io/astronomy/lp/) 的 EOG VIIRS 年度灯光模型，等级为估算值。

朝晚霞资料来自[光候 FotoPlan](https://www.foto360.cn/fotoplan/glow-map)。地图按色带估读等级，区县模式读取当日各区预报。示例中的两种结果分别标注来源和同日缓存情况。底图沿用项目地图资料，高程与区划素材包括 Mapzen、USGS、NOAA 和 DataV。完整地图只做无损 WebP 转码，保留原始线位、标签和图例。

六段天气 GIF 从机器人输出的 1080 × 1080 视频抽帧转码，覆盖各自的完整时间范围，时间均为北京时间。每段均附一张原尺寸的解码帧。首页的浅色和深色日出水波标志使用与天气图相同的绘制程序。

广州和通透度样例使用历史预报网格按小时拼接，未补入历史预警和站点实测修正。通透度为项目自定的画面分档，不能代替气象观测或官方预警。

天气与空气数据来自 [ECMWF](https://www.ecmwf.int/)、[CAMS](https://atmosphere.copernicus.eu/) 与 [Open-Meteo](https://open-meteo.com/)。视频底图所用资料包括 [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/)、[geoBoundaries](https://www.geoboundaries.org/)、[CTAmap / cn-atlas](https://github.com/BarbarossaWang/cn-atlas) 及相关政府地图资料。

冈仁波齐的两日、三日路线及分段里程采用[普兰县人民政府 2024 年 4 月公布的徒步时间分配](https://www.pulan.gov.cn/info/2001/12271.htm)。[冬季闭园公告](https://wlt.xizang.gov.cn/xccx/lytg/202610/t20261011_562104.html)于 2026-10-10 签发，次日由西藏自治区文旅厅刊载，2026-12-24 复核。沿线预报位置取自 [OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright) 标注的[塔钦](https://www.openstreetmap.org/node/12903788393)、[曲古寺](https://www.openstreetmap.org/node/13724726640)、[止热寺](https://www.openstreetmap.org/node/1360226221)、[卓玛拉山口](https://www.openstreetmap.org/node/1360166949)和[尊珠寺（祖楚寺）](https://www.openstreetmap.org/node/1360217888)。[住宿资料](https://www.tibetcn.com/tours/group16.html)用于核对尊珠寺别称和附近民宿。

武功山样例的逐日位置依据[武功山三日客栈参考](https://travelnews.qunar.com/qa_strategy/wugongshan-three-day-through-hiking-guide)，地名坐标由 [OpenStreetMap](https://www.openstreetmap.org/copyright) 提供。08—18 时按路线顺序示意移动，仅供行程参考。客栈位置、季节营业和房态仍需出发前确认。

状态卡中的品牌标志来自对应提供商的官方网站或官方状态页，仅用于识别所查询的服务：OpenAI、DeepSeek、Gemini、Claude、Kimi。

OpenAI 异常样例依据 [ChatGPT Work and Dots Errors 官方事件](https://status.openai.com/incidents/01M6P50GPP1V98EF8MJ9SH393R)及[官方状态接口](https://status.openai.com/api/v2/summary.json)。受影响服务为 ChatGPT Work、Dots 与 Codex Web。11 月 6 日 01:05（北京时间）官方更新为采取缓解措施后观察恢复。接口未列出受影响组件，展示样例按事件页面补全，其他服务仍保留接口返回的状态。该图记录采集时的情况，不表示全部 OpenAI API 中断，也不表示阅读时仍有故障。

其他服务快照来自 [DeepSeek](https://status.deepseek.com/)、[Gemini](https://aistudio.google.com/status)、[Claude](https://status.claude.com/) 和 [Kimi](https://status.moonshot.cn/) 的官方状态页。

数字字体使用 [Geist Mono](https://github.com/google/fonts/tree/main/ofl/geistmono)，遵循 SIL Open Font License 1.1。中文使用运行主机字体。天气版式、天气摘要图形、户外指数手写字和机器人形象使用项目维护者提供或定制的素材。
