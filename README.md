<h1 align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/mark-dark.webp"><img src="docs/images/mark-light.webp" width="54" align="middle" alt="亚历克斯日出水波标志"></picture> 亚历克斯 QQ Bot</h1>

<p align="center">在 QQ 查天气、看星空、订阅晚霞、找自习室。</p>
<p align="center">
  <a href="#双地点早报">双地点早报</a> ·
  <a href="#观星指数">观星</a> ·
  <a href="#整夜云图与光污染">光污染</a> ·
  <a href="#朝晚霞预报">朝晚霞</a> ·
  <a href="#两日天气与户外指数">天气与户外</a> ·
  <a href="#动态天气">动态天气</a><br>
  <a href="#自习室与定时提醒">自习提醒</a> ·
  <a href="#群聊反馈">反馈</a> ·
  <a href="#控制台">控制台</a> ·
  <a href="#怎么问">指令表</a> ·
  <a href="#在新设备上一键接入-qq-mcp">QQ MCP</a>
</p>

## 看看效果

天气与观星样图使用历史预报或模拟数据，服务状态为历史快照。控制台、群聊、预警和课表使用演示数据。[素材来源](docs/public-assets.md)

### 双地点早报

工作日关心两座城市的天气，周末想比较两个观星点？在控制台的群设置里打开「早间天气」，填好预报地点和第二地点，保存后就能按填写顺序左右对照。第二地点留空时仍发单地点长图。

「观星指数订阅」可以跟随早报的两个地点，也可以另选一到两个观测点。两项都订阅时，先收到一张天气图，再收到一张观星图。每个地点独立计算，互不平均。

<img src="docs/images/dual-morning.png" width="900" alt="两张早报的顶部节选。上图为北京与广州的天气演示，下图为昆明与珠峰大本营的观星预报回放">

<details>
<summary>展开完整天气早报 · 北京与广州（演示数据）</summary>

<img src="docs/images/dual-weather.png" width="1000" alt="北京和广州左右并排的天气长图，分别展示两日温度、空气质量、降水、云量和户外时段">

</details>

<details>
<summary>展开完整观星早报 · 昆明与珠峰大本营（2026 年 12 月 14 日回放）</summary>

<img src="docs/images/dual-stars.png" width="1000" alt="昆明观星指数 75 分，珠峰大本营 84 分，分列展示推荐时段、月光、周边云况、光污染和观测条件">

</details>

### 观星指数

`大肥鱼 发 观星指数 珠峰大本营`<br>
`大肥鱼 今晚北航沙河校区观星指数`

<p align="center">
  <img src="docs/images/stargazing-everest-summary.webp" width="49%" alt="珠峰大本营观星指数 84 分，天文夜从 20:42 至次日 07:33，末两小时为推荐时段">
  <img src="docs/images/stargazing-shahe-summary.webp" width="49%" alt="北航沙河校区观星指数 43 分，前半夜好于后半夜，观测条件不稳定">
</p>

用 2026 年 12 月 14 日的预报回算，**珠峰大本营 84 分**，推荐次日 05:33–07:33。**北航沙河校区 43 分**，前半夜相对好些，但没有连续两小时达到推荐门槛。

**每天早上看今晚的星空**　打开控制台「天气订阅 → 观星指数订阅」，选择群聊或主人私聊，勾选订阅并保存。每个会话默认关闭。群聊跟随本群早报时间，默认北京时间 07:30。观测点可以跟随天气早报，也可以单独指定。每天都发，分数低也能收到。

<details>
<summary>展开订阅设置和北京 31 分的完整预报</summary>

演示群「天文社」把早报设在 08:10。两项都订阅时，先发天气图，再发今晚的观星图。也可以只订阅观星。点击「预览观星图」可以先看效果，预览不会向 QQ 发消息。

<img src="docs/images/console-stars.png" width="1000" alt="天文社的观星订阅设置，时间随早报，地点跟随北京，右侧预览 31 分的观星图">

用 2026 年 12 月 21 日下午的北京预报回算，盈凸月到次日 05:27 才落下，天文晨光始于 05:55。前半夜云更少，整夜没有连续两小时达到 60 分。

<img src="docs/images/stargazing-beijing-subscription.png" width="640" alt="北京观星指数完整长图，含整夜评分、前后半夜云况、视宁度和光污染">

</details>

<details>
<summary>展开珠峰大本营全图，比较前后半夜</summary>

`大肥鱼 发 观星指数 珠峰大本营`

周边平均云量由 25% 降至 13%。月亮在 23:53 落下。淡紫线标出推荐的两小时，青色带表示无月，金色带越亮表示月光干扰越强。第 03 张卡片单列光污染和波特尔参考等级，第 04 张对比前后半夜的观测条件。

<img src="docs/images/stargazing-everest.webp" width="780" alt="珠峰大本营整夜观星报告，含分时评分、前后半夜云图、阵风、视宁度、PM2.5、AOD 和光污染 2 级区">

</details>

<details>
<summary>展开北航沙河校区全图，查看高德搜索结果</summary>

`大肥鱼 今晚北航沙河校区观星指数`

需要在线搜索地名时，机器人按高德返回顺序采用首个坐标有效的地点。这次“北航沙河校区”的第一项是北京市昌平区的**北京航空航天大学沙河校区**，完整名称出现在图首。该点周边平均云量从 37% 增至 72%。

<img src="docs/images/stargazing-shahe.webp" width="780" alt="高德首项北京航空航天大学沙河校区的观星报告，后半夜周边云量增至 72%，光污染为 7 级区">

</details>

<details>
<summary>再看两种夜空，昆明 75 分与北京延庆 23 分</summary>

同一天，昆明前半夜周边云量只有 4%，月亮逐渐降低，22:51 月落。计入月光后，推荐时段从 20:00–22:00 移到 22:00–次日 00:00。延庆后半夜周边云量升至 83%，整夜没有稳定的观星时段。

<p align="center">
  <img src="docs/images/stargazing-kunming.webp" width="49%" align="top" alt="昆明观星指数完整图，75 分，适宜观星，推荐 22:00 到次日 00:00">
  <img src="docs/images/stargazing-yanqing.webp" width="49%" align="top" alt="北京延庆观星指数完整图，23 分，厚云遮挡，不宜观星">
</p>

</details>

<details>
<summary>头顶晴朗，为什么观星分数仍可能偏低？</summary>

- **时间范围**从天文昏影终到次日天文晨光始，按时长平分前后半夜。图上时间为北京时间。
- **周边云况**同时看头顶和半径 100 公里内的云，尤其关注上风向、阵云和两套预报的差异。附近频繁有云经过时，头顶一时晴朗也会扣分。
- **逐时评分**先看大气透明度、视宁度、风和结露风险，再考虑云的遮挡。透明度参考 PM2.5、气溶胶光学厚度（AOD）和能见度。降水、浓雾等会限制得分。
- **月光干扰**按观测地计算月出、月落和月亮高度，每 10 分钟结合月相估算月光对暗星的影响。月落后不再因月光扣分。主卡百分比为夜间中点的月面照亮比例，月亮的位置和倾角为插画示意。月球资料缺失时标明仅评估天气。
- **整夜总分**由最佳连续两小时的表现（60%）和天文夜平均分（40%）合成。只有连续两小时各时段均达到 60 分，才给出推荐窗口。
- **人工光污染单独列出，权重为零**。评分面向肉眼看暗星和广角星空摄影，未计山体遮挡和特定天体高度。月光较强时仍可考虑观测月面和亮星。

</details>

### 整夜云图与光污染

`大肥鱼 发 观星云图 珠峰大本营` 查看 **100 × 100 公里**的整夜平均云量，越白表示云越多。换成 `大肥鱼 发 光污染地图 北京延庆`，就能比较周边夜空的明暗，深蓝色一带更暗。

<p align="center">
  <img src="docs/images/stargazing-clouds.webp" width="39%" alt="珠峰大本营整夜平均云量预报，中心为观测点，右下方云量较多">
  <img src="docs/images/light-pollution-preview.webp" width="50%" alt="北京延庆光污染地图，中心点天顶亮度为 19.14 mag/arcsec²">
</p>

<details>
<summary>展开两张完整地图和图例</summary>

**珠峰大本营 · 2026 年 12 月 14 日 20:42 至次日 07:33**

<img src="docs/images/stargazing-clouds.webp" width="850" alt="珠峰大本营整夜云图原图，包含方向、距离圈和百分比色标">

**北京延庆 · 2025 年夜空亮度模型**

光污染图适合提前选址。数值单位为 mag/arcsec²，数值越大，夜空越暗。年度模型不反映当晚云层或临时灯光的变化。

<img src="docs/images/light-pollution.webp" width="960" alt="延庆及周边的完整天顶亮度图，含人工光占比、比例尺与色阶">

</details>

### 朝晚霞预报

在北京、天津可以手动查当天的朝霞和晚霞。发送 `大肥鱼 发 晚霞 北京` 看全市及周边分布。订阅晚霞后，机器人在**每天 11:00（北京时间）** 检查当天预报。达到门槛才推送，先发文字，再发一张放大全市、突出高值区的图。朝霞仅供手动查询。

**北京 · 2026 年 12 月 13 日样例**　左图为手动查询，右图为订阅预览。青色轮廓标出延庆区，白点指向地图上估读的最强位置。

> 今日「北京市延庆区」晚霞预计达到「中到大烧」（按光候地图估读）。当地日落 16:53，方位 240°。

<p align="center">
  <img src="docs/images/sunset-beijing-preview.webp" width="49%" alt="手动查询的北京晚霞广域图，显示华北周边和北京代表点的日落信息">
  <img src="docs/images/sunset-yanqing-preview.webp" width="49%" alt="北京晚霞订阅的放大图，完整显示北京市并高亮延庆区，周围区域仍可见">
</p>

<details>
<summary>展开北京晚霞、延庆高亮和天津朝霞原图</summary>

`大肥鱼 发 晚霞 北京`

<img src="docs/images/sunset-beijing.webp" width="960" alt="北京当日晚霞预报广域原图，显示东城区代表点的日落时间和方位">

**订阅预览 · 地图最强点**

<img src="docs/images/sunset-yanqing.webp" width="960" alt="延庆区高亮的全市晚霞原图，按光候地图估读为中到大烧">

`大肥鱼 发 朝霞 天津`

<img src="docs/images/sunrise-tianjin.webp" width="960" alt="天津当日朝霞预报原图，显示日出 07:21、方位 120 度和周边分布">

</details>

<details>
<summary>展开晚霞订阅设置和区县指数图</summary>

在「晚霞订阅」里选接收会话和城市，设置最低门槛，再点「预览晚霞」。预览不会向群里发消息。

<img src="docs/images/console-sunset.webp" width="1056" alt="演示群订阅北京市晚霞，选择地图最强点、门槛中到大烧，右侧预览文字和放大图">

- **地图最强点**按光候粗网格的颜色估读，找出市内最高值所在区。可选微微烧、小烧、小到中烧、中到大烧、大烧五档。
- **区县指数**比较 16 个区的公开预报，支持自定 1%–100% 的门槛，保留并列最高区。同一天的样例中，昌平区和怀柔区并列 77%。两种方法的数据粒度不同，最高区可能不同。

<img src="docs/images/sunset-district.webp" width="960" alt="北京晚霞区县指数原图，昌平和怀柔并列最高，指数 77%，包含同日缓存">

</details>

### 群聊反馈

群成员发送 `大肥鱼 反馈 观星指数能加上月出和月落时间吗？`，也可以用 `大肥鱼 issue 内容`。保存成功后，机器人会在群里确认收到。

> 已收到反馈，马上去拿小皮鞭抽开发者~

控制台的「群聊反馈」按时间倒序显示提交时间、反馈人、群聊和正文。下图第一条就是上面的例子。

<img src="docs/images/console-feedback.webp" width="920" alt="群聊反馈演示列表，第一行是星空摄影社小林提出的月出月落建议">

<details>
<summary>展开完整反馈列表，查看限额和离线补收说明</summary>

<img src="docs/images/console-feedback.webp" width="1056" alt="群聊反馈完整面板，含北京时间、成员标识、群名和反馈内容，均为虚构样例">

- 两种固定指令共用额度，**每人每群每天 3 条**，北京时间零点重置。普通聊天不会自动记作反馈。
- 收集反馈不调用大模型。主服务暂时中断时，已接收该群设置且仍在线的普通 QQ 通道可暂存反馈，恢复后重新校验。超过 5 分钟只补记，不补发群内回执。
- 服务器或接收通道离线时无法保证接收新反馈。请勿在群里填写密码、令牌等敏感信息。

</details>

### 控制台

**调整群顺序**　进入「群聊与功能 → 我的群 → 排序」，拖动左侧手柄，或用上下箭头移动，然后点「保存顺序」。下图把“天台观测组”从第三位移到第一位。保存后，其他设备和订阅页的群列表也会沿用新顺序，消息投递顺序保持不变。

<p align="center">
  <img src="docs/images/console-order.gif" width="430" alt="演示拖动天台观测组到第一位，保存顺序按钮变为可用">
</p>

<details>
<summary>展开排序窗口原图、账号连接和逐群设置</summary>

<img src="docs/images/console-order.webp" width="540" alt="调整群顺序窗口，天台观测组已移至第 1 位">

**连接与账号**　普通 QQ 和官方 Bot 分开管理。普通 QQ 连接后会读取群列表，新加入的群可直接出现在「我的群」，无需先发消息。管理员可以逐群确认使用哪个账号。

<img src="docs/images/console-accounts.webp" width="1056" alt="连接与账号面板，普通 QQ 和官方 QQ Bot 并列显示">

**群聊与功能**　每个群单独设置功能、早报地点和时间。唤醒词库全局共用，各群可单独开关。关闭普通聊天后，仍可用自然语言查询已开放的工具。

<img src="docs/images/console.webp" width="1380" alt="控制台完整截图，含我的群、排序入口、群内账号、各项功能、定时推送和帮助页备注">

</details>

<details>
<summary>展开实时气象预警设置和多区合并样例</summary>

群里发 `大肥鱼 /开启实时预警 北京海淀`，再用 `大肥鱼 /实时预警` 查看当前会话的订阅。也可以在控制台分别设置接收群和地区。

<img src="docs/images/console-alerts.webp" width="1056" alt="星空摄影社演示订阅了北京市延庆区和河北省张家口市的气象预警">

城市订阅收到同一轮的多份区县预警时，会在一张图里列出。下面用**模拟预警**展示南京江宁区升级到黄色时，如何同时查看浦口区和南京市气象台的通告。

<img src="docs/images/alert-nanjing.webp" width="660" alt="南京暴雨预警模拟图，江宁区由蓝色升级到黄色，合并展示本轮三份通告">

</details>

<details>
<summary>展开新版 /help 完整帮助图，查看本群的指令和订阅</summary>

`大肥鱼 /help` 按本群实际开放的功能和唤醒词生成。这个演示群订阅了 07:30 北京早间天气、07:30 三号楼自习简报，以及 11:00 检查的北京晚霞。

<img src="docs/images/help.webp" width="675" alt="演示群帮助图，含观星、光污染、朝晚霞、群聊反馈、定时提醒和已订阅的三项推送">

</details>

### 自习室与定时提醒

`大肥鱼 发 三号楼空教室情况` 查询北航学院路校区的空教室。下图用**模拟课表**演示三号楼自习简报。117 教室从 08:00 到 22:15 连续空闲，想从早坐到晚，可以先看这一间。

<img src="docs/images/campus-summary.webp" width="810" alt="三号楼自习简报示例，117 小教室全天空闲，逐节课表与上午建议并列展示">

<details>
<summary>展开完整自习简报，查看 14 节课和上午、下午和晚上的推荐教室</summary>

绿色表示该节课表空闲，白色表示有课。优先推荐能覆盖整段自习时间的小教室，需要换座时给出衔接方案。老主楼单列参考，实际开放和座位情况以现场为准。

<img src="docs/images/campus.webp" width="900" alt="三号楼自习指南示例数据，含 37 间教室、老主楼参考、课节时间表及上午下午晚上的分级建议">

</details>

**定时提醒**　开启后可以直接说 `大肥鱼 十分钟后提醒我出门看云图`。例如 20:00 提出请求，机器人会给出一条确认消息。

```text
已新增单次提醒 9d6496a312
北京时间 2026-12-14 20:10:00
出门看云图
```

可以继续问「我有哪些定时任务？」或要求修改、取消自己的任务。支持单次、每天和每周。要提醒群里的其他人，请从群成员列表中实际 @ 对方。

### 两日天气与户外指数

`大肥鱼 发 天气 广州` 先看两天的气温、降水、风、PM2.5 和分上午、下午计算的户外指数。展开后能按小时比较云量和降水，选择适合出门的时段。

<img src="docs/images/weather-summary.webp" width="640" alt="广州两日天气摘要，含毛毛雨插画、高通透标注、温度范围、降水、风、湿度与户外评级">

<details>
<summary>展开查看完整天气图与逐小时曲线</summary>

<img src="docs/images/weather.webp" width="960" alt="完整广州两日天气图，含温度、PM2.5、降水与云量曲线">

</details>

主卡用 **18 种天气插画** 区分晴雨、雨雪强度和雷暴。圆点后显示当天的通透度。「晴 · 水晶天」表示天气晴朗、白天空气通透且云量很少，「晴 · 轻度霾」表示有阳光，但远景会发灰。

<details>
<summary>对照水晶天、高通透、轻度霾、中度霾和重度霾</summary>

<img src="docs/images/weather-clarity.webp" width="886" alt="五档通透度历史预报对照，展示太阳、云层和远山随霾加重而逐渐变淡的过程">

**水晶天**要求北京时间 06:00–18:00 平均云量不超过 10%，PM2.5 均值不超过 10 µg/m³，能见度始终至少 15 公里，还要满足逐小时上限和湿度等条件。**高通透**允许有更多的云。霾的三档结合连续三小时的能见度和 PM2.5 预报判断。无法可靠判断时显示「霾况未知」。

卡内的 PM2.5 峰值覆盖全天。例如北京 5 月 7 日白天均值只有 5.5 µg/m³，全天峰值 67.3 µg/m³ 出现在 23:00。以下五张是历史预报回放，通透度为项目估算。

<details>
<summary>北京 · 2026-05-07 · 晴 · 水晶天完整天气图</summary>

<img src="docs/images/weather-clarity-1.webp" width="900" alt="北京2026-05-07两日天气完整预报，晴，水晶天，含逐小时曲线和户外时段">

</details>

<details>
<summary>保定 · 2026-10-21 · 晴 · 高通透完整天气图</summary>

<img src="docs/images/weather-clarity-2.webp" width="900" alt="保定2026-10-21两日天气完整预报，晴，高通透，含逐小时曲线和户外时段">

</details>

<details>
<summary>武汉 · 2026-10-08 · 晴 · 轻度霾完整天气图</summary>

<img src="docs/images/weather-clarity-3.webp" width="900" alt="武汉2026-10-08两日天气完整预报，晴，轻度霾，含逐小时曲线和户外时段">

</details>

<details>
<summary>北京 · 2026-12-12 · 阴 · 中度霾完整天气图</summary>

<img src="docs/images/weather-clarity-4.webp" width="900" alt="北京2026-12-12两日天气完整预报，阴，中度霾，含逐小时曲线和户外时段">

</details>

<details>
<summary>郑州 · 2026-01-25 · 阴 · 重度霾完整天气图</summary>

<img src="docs/images/weather-clarity-5.webp" width="900" alt="郑州2026-01-25两日天气完整预报，阴，重度霾，含逐小时曲线和户外时段">

</details>

</details>

<details>
<summary>看全 18 种主卡，比较不同的雨势、积雪和闪电</summary>

下图使用模拟数据展示各类天气。阵雨只遮住一部分天空，冻雨有枝头冰挂，强雷暴的闪电带有分支。展开下方各组可查看对应的完整天气图。

<img src="docs/images/weather-scenes.webp" width="1080" alt="18 种天气主卡总览，从晴、少云到冻雨和强雷暴，使用模拟数据">

<details>
<summary>晴与云量 · 4 张完整天气图</summary>

<p align="center">
  <img src="docs/images/weather-scene-01.webp" width="49%" align="top" alt="晴模拟天气报告全图，含主卡、逐小时曲线和户外建议">
  <img src="docs/images/weather-scene-02.webp" width="49%" align="top" alt="少云模拟天气报告全图，含主卡、逐小时曲线和户外建议">
</p>

<p align="center">
  <img src="docs/images/weather-scene-03.webp" width="49%" align="top" alt="晴间多云模拟天气报告全图，含主卡、逐小时曲线和户外建议">
  <img src="docs/images/weather-scene-04.webp" width="49%" align="top" alt="阴模拟天气报告全图，含主卡、逐小时曲线和户外建议">
</p>

</details>

<details>
<summary>降雨与阵雨 · 6 张完整天气图</summary>

<p align="center">
  <img src="docs/images/weather-scene-05.webp" width="49%" align="top" alt="毛毛雨模拟天气报告全图，含主卡、逐小时曲线和户外建议">
  <img src="docs/images/weather-scene-06.webp" width="49%" align="top" alt="小雨模拟天气报告全图，含主卡、逐小时曲线和户外建议">
</p>

<p align="center">
  <img src="docs/images/weather-scene-07.webp" width="49%" align="top" alt="中雨模拟天气报告全图，含主卡、逐小时曲线和户外建议">
  <img src="docs/images/weather-scene-08.webp" width="49%" align="top" alt="大雨模拟天气报告全图，含主卡、逐小时曲线和户外建议">
</p>

<p align="center">
  <img src="docs/images/weather-scene-09.webp" width="49%" align="top" alt="阵雨模拟天气报告全图，含主卡、逐小时曲线和户外建议">
  <img src="docs/images/weather-scene-10.webp" width="49%" align="top" alt="强阵雨模拟天气报告全图，含主卡、逐小时曲线和户外建议">
</p>

</details>

<details>
<summary>降雪与阵雪 · 4 张完整天气图</summary>

<p align="center">
  <img src="docs/images/weather-scene-11.webp" width="49%" align="top" alt="小雪模拟天气报告全图，含主卡、逐小时曲线和户外建议">
  <img src="docs/images/weather-scene-12.webp" width="49%" align="top" alt="中雪模拟天气报告全图，含主卡、逐小时曲线和户外建议">
</p>

<p align="center">
  <img src="docs/images/weather-scene-13.webp" width="49%" align="top" alt="大雪模拟天气报告全图，含主卡、逐小时曲线和户外建议">
  <img src="docs/images/weather-scene-14.webp" width="49%" align="top" alt="阵雪模拟天气报告全图，含主卡、逐小时曲线和户外建议">
</p>

</details>

<details>
<summary>雾、冻雨与雷暴 · 4 张完整天气图</summary>

<p align="center">
  <img src="docs/images/weather-scene-15.webp" width="49%" align="top" alt="雾模拟天气报告全图，含主卡、逐小时曲线和户外建议">
  <img src="docs/images/weather-scene-16.webp" width="49%" align="top" alt="冻雨模拟天气报告全图，含主卡、逐小时曲线和户外建议">
</p>

<p align="center">
  <img src="docs/images/weather-scene-17.webp" width="49%" align="top" alt="雷阵雨模拟天气报告全图，含主卡、逐小时曲线和户外建议">
  <img src="docs/images/weather-scene-18.webp" width="49%" align="top" alt="强雷暴模拟天气报告全图，含主卡、逐小时曲线和户外建议">
</p>

</details>

</details>

<details>
<summary>展开广州早报与 48 小时空气预报</summary>

这组广州历史预报覆盖 2026 年 11 月 3 日至 4 日。当天早报和 48 小时空气预报使用同一组数据，峰值均为 81.7 µg/m³，出现在 11 月 3 日 23:00。

<img src="docs/images/morning-guangzhou.webp" width="820" alt="广州天气早报完整图，展示毛毛雨、高通透、当天户外时段和两日天气趋势">

<img src="docs/images/air-guangzhou.webp" width="650" alt="广州 48 小时 PM2.5 完整曲线，含峰值时间和浓度分级">

</details>

<details>
<summary>展开 PM2.5 示例，比较全市和区内的小时观测值</summary>

以 2026 年 12 月 12 日 14:00 的站点数据为例，查询北京时，该小时有效站点中的最高读数为 **81 µg/m³**。限定海淀区后，同一小时为 **76 µg/m³**。天气图中有站点资料的时段按小时计算，过期或缺少读数时省略。

单独查看未来 48 小时曲线用 `大肥鱼 发 空气 北京`，查看动态分布用 `大肥鱼 发 动态PM2.5 北京`。

</details>

### 徒步天气与住宿

**冈仁波齐转山**　发送 `大肥鱼 发 徒步 冈仁波齐转山`，默认查看三日线。发送 `大肥鱼 发 徒步 冈仁波齐 两日` 可切到两日线。两种走法都从塔钦出发，经过曲古寺、止热寺、卓玛拉山口和尊珠寺，再回到塔钦。里程采用[普兰县公布的全程步行方案](https://www.pulan.gov.cn/info/2001/12271.htm)。

<details>
<summary>展开三日线和两日线的完整预报，比较每日里程和住宿点夜温</summary>

以下为 2026 年 12 月 24 日查询的历史样例。按[西藏自治区文旅厅刊载的公告](https://wlt.xizang.gov.cn/xccx/lytg/202610/t20261011_562104.html)，冈仁波齐景区自 2026 年 10 月 20 日起闭园，2027 年开园时间另行通知。

**三日线**　每天约 22、22、12 公里，分别在止热寺、尊珠寺附近过夜。

<img src="docs/images/hiking-kailash-3.png" width="800" alt="冈仁波齐三日转山全图，第二天经卓玛拉山口至尊珠寺，含两晚室外最低温">

**两日线**　第一天约 22 公里，在止热寺附近过夜。第二天约 34 公里，越过山口后当日返回塔钦。

<img src="docs/images/hiking-kailash-2.png" width="800" alt="冈仁波齐两日转山全图，含止热寺夜温及第二天返回塔钦的逐时天气">

</details>

`大肥鱼 发 徒步 武功山 不露营` 按沿途位置逐日展示天气和有资料支持的住店方案。露营时会列出营地夜温，按各晚最低温给出睡袋 Comfort 舒适温标建议。

<img src="docs/images/hiking-summary.webp" width="720" alt="武功山三日徒步天气摘要，按铁蹄峰、金顶、发云界等沿途位置取预报">

<details>
<summary>展开查看完整徒步天气、逐日路线与住宿方案</summary>

<img src="docs/images/hiking.webp" width="1080" alt="武功山三日沿线客栈方案，含逐时温度、云量、降水、夜温及来源">

</details>

路线资料有缺项时，后台会补查公开路书，并保留引用、日期和核验状态。历史路书里的开放信息和房态仍需出发前确认。

### 动态天气

`大肥鱼 发 48h动态风力图 桦皮岭`

流线指向风吹去的方向，颜色表示离地 10 米处的风速，单位为 m/s。右上角是北京时间，底部时间轴标出当前进度。

<p align="center">
  <img src="docs/images/forecast-video.gif" width="560" alt="桦皮岭 48 小时风场动图，流线沿风向连续移动，颜色表示风速">
</p>

<details>
<summary>展开桦皮岭风场的高清原帧</summary>

<img src="docs/images/forecast-video.webp" width="1080" alt="桦皮岭 ECMWF IFS 风场完整视频帧，含地名、风速色阶、有效时间与预报来源">

</details>

QQ 内收到的是动态气象视频。这里用 GIF 回放六段历史样例，保留完整时段。展开各项可查看动图和 1080 × 1080 原帧。

<details>
<summary>桦皮岭 · 48 小时云量</summary>

`大肥鱼 发 动态云图48h 桦皮岭`　ECMWF IFS

<p align="center">
  <img src="docs/images/forecast-cloud.gif" width="496" alt="桦皮岭48 小时云量动图，云层随时间移动，白色越亮表示云量越多">
</p>

**高清原帧**

<img src="docs/images/forecast-cloud.webp" width="1080" alt="桦皮岭48 小时云量完整视频帧，含时间轴和数据来源">

</details>

<details>
<summary>桦皮岭 · 48 小时降水</summary>

`大肥鱼 发 48h动态降水 桦皮岭`　NOAA GFS

<p align="center">
  <img src="docs/images/forecast-rain.gif" width="512" alt="桦皮岭48 小时降水动图，逐小时降水分布与雨雪标记">
</p>

**高清原帧**

<img src="docs/images/forecast-rain.webp" width="1080" alt="桦皮岭48 小时降水完整视频帧，含时间轴和数据来源">

</details>

<details>
<summary>桃源仙谷 · 24 小时气温</summary>

`大肥鱼 发 动态温度 桃源仙谷`　ECMWF IFS

<p align="center">
  <img src="docs/images/forecast-temp.gif" width="504" alt="桃源仙谷24 小时气温动图，昼夜气温变化和山区温度分布">
</p>

**高清原帧**

<img src="docs/images/forecast-temp.webp" width="1080" alt="桃源仙谷24 小时气温完整视频帧，含时间轴和数据来源">

</details>

<details>
<summary>华北 · 48 小时 PM2.5</summary>

`大肥鱼 发 48h动态PM2.5 华北`　CAMS 全球

<p align="center">
  <img src="docs/images/forecast-pm.gif" width="504" alt="华北48 小时 PM2.5动图，不同地区的 PM2.5 浓度变化">
</p>

**高清原帧**

<img src="docs/images/forecast-pm.webp" width="1080" alt="华北48 小时 PM2.5完整视频帧，含时间轴和数据来源">

</details>

<details>
<summary>桦皮岭 · 过去 6 小时卫星云图</summary>

`大肥鱼 发 历史云图 桦皮岭`　日本气象厅葵花卫星 B13 红外观测

<p align="center">
  <img src="docs/images/forecast-sat.gif" width="480" alt="桦皮岭过去 6 小时卫星云图动图，红外观测记录的云系移动过程">
</p>

**高清原帧**

<img src="docs/images/forecast-sat.webp" width="1080" alt="桦皮岭过去 6 小时卫星云图完整视频帧，含时间轴和数据来源">

</details>

可查询城市、省区、大区和部分景点、山峰、村庄或徒步路线，例如 `大肥鱼 发 动态降水 广东`。云量、降水和风力优先使用 ECMWF IFS，可回退 NOAA GFS。温度使用 ECMWF IFS，PM2.5 使用 ECMWF/CAMS。

### AI 服务状态

`大肥鱼 查 OpenAI 状态` 也可换成 DeepSeek、Gemini、Claude 或 Kimi。有故障时，红色信息区列出受影响服务、事件说明和最新修复进展。

<img src="docs/images/providers.webp" width="960" alt="OpenAI、DeepSeek、Gemini、Claude、Kimi 五家服务状态卡片节选">

以下为 **2026-11-06 上午的官方状态快照**。当天 ChatGPT Work、Dots 与 Codex Web 受影响。OpenAI 已采取缓解措施，正在观察恢复情况。详见[官方事件记录](https://status.openai.com/incidents/01M6P50GPP1V98EF8MJ9SH393R)。图片不代表阅读时的实时状态。

<details>
<summary>展开 OpenAI 服务异常与处理进展</summary>

<img src="docs/images/provider-openai.webp" width="800" alt="OpenAI 完整故障报告，含受影响服务、错误率升高说明及修复后观察进展">

</details>

<details>
<summary>展开 DeepSeek 完整状态图</summary>

<img src="docs/images/provider-deepseek.webp" width="800" alt="DeepSeek 完整服务状态图">

</details>

<details>
<summary>展开 Gemini 完整状态图</summary>

<img src="docs/images/provider-gemini.webp" width="800" alt="Gemini 完整服务状态图">

</details>

<details>
<summary>展开 Claude 完整状态图</summary>

<img src="docs/images/provider-claude.webp" width="800" alt="Claude 完整服务状态图">

</details>

<details>
<summary>展开 Kimi 完整状态图</summary>

<img src="docs/images/provider-kimi.webp" width="800" alt="Kimi 完整服务状态图">

</details>

## 能做什么

支持官方 QQ Bot 和普通 QQ。群里 **@机器人**，或用已启用的唤醒词加空格，例如 `大肥鱼 今晚北航沙河校区观星指数`。发送 `大肥鱼 /help` 查看本群可以使用的功能。主人私聊可直接提问。

通过 Python LangChain 调用工具，查询两日天气、全球降水雷达或徒步沿线的营地夜温。在群里可以分别订阅早间天气、观星指数、三号楼自习简报、气象预警和晚霞。早间天气默认 07:30，每群可设置一到两个地点和发送时间。自习简报固定 07:30 发送。

## 怎么问

可以使用群里启用的不同唤醒词。

```text
大肥鱼 北京明天要带伞吗？
小瘦鱼 看看新疆未来两天的动态温度
梁圣 外面打雷了，看看成都的雷达图
大肥鱼 周末去党岭徒步，天气和睡袋温标怎么样？有不露营的方案吗？
```

下表列出常用指令，省略了群聊中的 @ 或唤醒词。固定指令可以直接调用工具。

| 想做什么 | 指令示例 |
| --- | --- |
| 当前聊天的帮助图 | `/help` |
| 今晚或明晚的观星指数 | `发 观星指数 珠峰大本营`、`发 观星指数 北京延庆 明晚` |
| 校园地名搜索 | `今晚北航沙河校区观星指数` |
| 整夜平均云量 | `发 观星云图 珠峰大本营` |
| 光污染地图 | `发 光污染地图 北京延庆` |
| 手动查询朝霞、晚霞 | `发 朝霞 天津`、`发 晚霞 北京` |
| 群聊反馈 | `反馈 内容`、`issue 内容` |
| 气象预警订阅 | `/开启实时预警 北京海淀`、`/关闭实时预警 北京海淀`、`/实时预警` |
| 两日天气 | `发 天气 广州` |
| PM2.5 曲线 | `发 空气 北京` |
| 全球降水雷达 | `发 雷达 成都` |
| 徒步沿线天气与住宿 | `发 徒步 党岭`、`发 徒步 冈仁波齐转山`、`发 徒步 冈仁波齐 两日` |
| 指定住店方案 | `发 徒步 武功山 不露营`，可在地名后加出发日期（YYYY-MM-DD） |
| 云量预报视频 | `发 云图 南京` |
| 历史卫星云图 | `发 历史云图 南京` |
| 48 小时云量预报 | `发 动态云图48h 华北` |
| 48 小时温度预报 | `发 48h动态温度 新疆` |
| 48 小时 PM2.5 预报 | `发 48h动态pm2.5 北京` |
| 动态风力图 | `发 48h动态风力图 桦皮岭` |
| 降水预报视频 | `发 动态降水 广东` |
| 服务状态 | `查 OpenAI 状态`，也可换成其他四家 |
| 自习教室 | `发 三号楼空教室情况` |
| 固定换算 | `1马里换公里` |

各群可用功能以当次 `/help` 为准。定时提醒可以用自然语言设置，例如 `大肥鱼 每周五晚上八点提醒我检查相机电池`。

## 在新设备上一键接入 QQ MCP

1. 请管理员在控制台的 **MCP 设备授权** 中，为这台设备生成专属令牌。
2. [下载 ZIP](https://codeload.github.com/Alexx-Powered/alex-bot/zip/refs/heads/main)，解压后用 Codex 或其他支持 Streamable HTTP 的 MCP 客户端打开项目目录。
3. 把下面这段提示词发给智能体。等本机出现密码输入框，再粘贴令牌。

> 请读取仓库里的 docs/qq-mcp-setup.md，帮我把 QQ MCP 接入当前设备的 MCP 客户端。复用已有连接。需要令牌时，让我在本机密码输入框填写。配置后列出 6 个工具，只调用 qq_status 验证，并告诉我连接、配对和暂停状态。

[查看智能体配置指南，含 Windows、macOS 和 Linux 的令牌录入方法](docs/qq-mcp-setup.md)

[展示图与素材来源](docs/public-assets.md)
