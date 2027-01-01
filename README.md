# WoWS 胜率曲线实验室 · `wows-winratecurve-lab`

一个纯前端离线运行的《战舰世界》（World of Warships）单船胜率曲线与等强度线可视化计算器。融合历史 25 档非线性曲率与近三版本三服单船分档数据，全部计算在浏览器本地完成，无后端、无联网请求。

- **在线访问（GitHub Pages）**：https://asarishan.github.io/wows-winratecurve-lab/
- **仓库地址**：https://github.com/Asarishan/wows-winratecurve-lab
- **离线单文件版**：可在本地运行 `python pack_standalone.py` 生成单文件 `wows_curve_lab_standalone.html`，下载后用 Chrome / Edge 直接双击打开。

---

## 项目缘起

超额胜率与四因子拆解最初基于 WG 公开战绩与 BiggusDickus_666 整理的欧服 25 档数据推导而来；但仅有舰种级 25 档数据，无法落地成面向单船的可视化计算器。

本项目在 NGA 两篇高质量数据分析帖的启发下，结合 **sakuyasPAD** 提供的初版等强度线交互 HTML 与 ShipTool 近三版本全服单船公开数据，将「宏观 $\alpha\text{–}\beta$ 等强度线雷达」与「25 档非线性复合曲线 + 四因子拆解 + 个人专精残差 + 七项局内指标」整合到了同一套离线计算引擎中。

---

## 核心功能

1. **动态等强度线（$\alpha \times \beta$ 强度图）**
   - 固定参照船与你的账号胜率 $W$，自动绘制等强度线与淡绿色优势半平面（斜率 $k = -1/(W-50)$，$W=50\%$ 时为竖线），同步计算当前筛选达标池排名（三档各 $\ge 500$ 场）。
   - 跨舰种 / 跨等级开启曲率时，横轴自动切换为曲率修正截距 $\alpha^*(W) = \alpha + \lambda R(W)$，保证半平面、排名与公式同源不冲突。
   - 悬浮任意散点可查看单船实测分段斜率（低→中 / 中→高弯折差 $\Delta\beta$）及与参照船的强弱反转交点 $W_{\text{cross}}$。

2. **复合理论胜率曲线**
   - 在 ShipTool 近期三档线性拟合上，叠加欧服 25 档经带约束三档零均值去趋势平滑后的非线性曲率残差 $R(W)$：
     $$WR(W) = 50 + \alpha + \beta (W - 50) + \lambda R(W)$$
   - 支持查单船、对比两艘（含强弱反转交点）、绝对胜率 / 超额胜率切换，默认叠加原始三档实测点并展示前后两段折线斜率，避免直线拟合抹平高分段撞墙/加速倾向。

3. **四因子超额胜率拆解 & 个人专精残差 $\delta$**
   - 严格守恒拆解同级环境、舰种底子、水平杠杆（线性杠杆 + 曲率修正）与单船差异：
     $$E(W) = D_{\text{env}} + D_{\text{base}} + D_{\text{skill}} + D_{\text{ship}} = WR(W) - W$$
   - 录入个人本船胜率（或胜场）与场次（按船独立保存在当前页内存，刷新即清），自动计算 Wilson 95% 抽样区间、个人专精残差 $\delta = Y_{\text{实测}} - WR(W)$（满足实测超额 $=$ 模型超额 $+\;\delta$）及分段复合逆算等效账号胜率。

4. **四套质心口径 & 浏览器内数据更新端口**（右上角「模型与口径设置」）
   - `0.15.10 分服分布倾斜校准`（默认）：以欧服 25 档厚尾先验按 0.15.8–0.15.10 各服三档真实占比做指数倾斜校准。
   - `NGA 48105351 一万场录像实测质心`（`45.008% / 51.699% / 59.638%`）：与 NGA 强度图帖 1:1 对齐。
   - `12.3–12.8 欧服原始质心`：保留历史欧服经验代理，用于敏感度对照。
   - `自定义三档质心`：手动修订低 / 中 / 高三档代理值，即时重算。
   - **数据更新与修订**：支持在设置抽屉内直接导入新版 `data.js`/`.json`，或选入 ShipTool 最新 1–3 服公开 `stats-*-3.js` 在浏览器本地实时解析并重算倾斜质心（自动写入浏览器 IndexedDB 缓存），并可一键导出新版 `data.js` 或一键恢复内置数据。

5. **七项战斗表现对照 & 跨版本三档对照**
   - 支持低 / 中 / 高三档同档对比（击杀、防御、伤害、潜在、生存率、侦察、占领），绝不跨档混比。

---

## 致谢与数据来源

衷心感谢以下社区作者、群友与开源数据源，没有这些公开数据与前期探索，本项目无法完成可视化落地：

- **初版交互 HTML 贡献**：特别感谢群友 **sakuyasPAD** 提供早期等强度线交互网页初版，为本项目的动态等强度线呈现、参照船 KPI 摘要与排行交互打下了清晰原型。
- **核心思路与实测质心灵感来源**：
  - NGA 数据杂谈帖 [《\[WG服\] \[数据杂谈\] 布伦努斯强还是得梅因强？数据分析舰船强度图，附八级到超战全图鉴》（tid=48204011）](https://ngabbs.com/read.php?tid=48204011) —— 启发了 $\alpha\text{–}\beta$ 强度图与等强度线选船视角；
  - NGA 数据帖 [《\[WG服\] 基于1万场录像的制裁局分析(附数据工具)》（tid=48105351）](https://ngabbs.com/read.php?tid=48105351)（作者 **ZiEL_youHer**）—— 提供了亚服 15.7–15.10 一万场录像实测三档账号胜率代理值（`45.008% / 51.699% / 59.638%`）。
- **基础统计数据与舰名元数据**：
  - **BiggusDickus_666**：12.3–12.8 欧服 25 档账号胜率与舰种活跃度统计（3,161 万场），为超额胜率理论与非线性曲率残差 $R(W)$ 提供底层依据；
  - **[ShipTool](https://shiptool.st/)**：公开三版本包（`0.15.8–0.15.10`，亚 / 欧 / 美三服共 38,742,399 场，821 艘 V–XI 级舰船），为单船分档胜率与七项局内指标提供实时样本；
  - **[Simohara / potato-radar](https://github.com/Simohara/potato-radar)**：舰船中英文译名与等级/舰种映射元数据参考。

> 本项目为玩家社区数据分析工具，与 Wargaming 无关；所有拟合结果均受组队比例、选船偏好、版本更迭及代理质心假设影响，仅作研究与交流参考。

---

## 仓库结构与本地验证

```text
├── index.html                 # 主页面
├── styles.css                 # 样式表
├── app.js                     # 纯前端计算引擎、图表渲染与本地数据导入/导出
├── data.js                    # 由 build_dataset.py 生成的离线数据包
├── build_dataset.py           # 原始数据清洗、KKT 零均值去趋势与质心倾斜校准脚本
├── verify_v2.mjs              # 10 项数学不变量与内存 DOM 回归测试
├── pack_standalone.py         # 一键打包单文件离线 HTML
├── LICENSE                    # MIT 许可证
└── .github/workflows/verify.yml
```

本地运行回归验收：

```bash
# 仅需 Node.js 18+（检验语法、生产 data.js 数学不变量与内存 DOM 回归）
node --check app.js
node verify_v2.mjs --node-only

# 完整套件（额外调用 Python 3 + NumPy 运行 build_dataset.py 内存合成契约测试）
node verify_v2.mjs
```

如需从头重跑 `build_dataset.py`，需准备原始输入目录（默认为 `../nga_posts/raw_data`，含 BiggusDickus `6month_data.csv` / `player_activity.csv`、ShipTool `stats-{asia,eu,com}-3.js` 与 `ships.json`）；如仅需更新新版本 ShipTool 数据，直接打开网页右上角「模型与口径设置 → 导入 ShipTool 包」即可免 Python 本地更新并导出新版 `data.js`。

打包单文件离线便携版（Python 3）：

```bash
python pack_standalone.py
# 输出 wows_curve_lab_standalone.html
```

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
