# 视准 SIGHTLINE · 3D FPS 反应射击训练场

> **看见。转向。击发。**

在线体验：<https://tudouecho.github.io/sightline/>

一个完全在浏览器本地运行的 3D 反应瞄准训练小游戏：以第一人称视角面对随机出现的人形轮廓靶，在「发现目标 → 转向定位 → 精准击发」中训练反应速度与控枪稳定性。每轮训练结束都会生成一份复盘报告（AAR），从准确、反应、首发、稳定四个维度打分，并给出角度诊断与针对性的提升处方。

项目使用纯原生 JavaScript（ES Modules）与 WebGL（Three.js r160），**无后端、无账号、无外部素材、无网络请求**：所有贴图、枪模与音效都在运行时程序化生成，成绩只保存在浏览器的 `localStorage` 中。

## 功能特性

- **五种训练预设** —— 基础校准、反应冲刺、甩枪视野、综合实战、极限压力；也可以自由微调时长、出靶间隔、目标角径、水平/垂直散布、存续时间、漂移、灵敏度与声音。
- **两套 3D 场景** —— 室内混凝土靶场、阴天城镇街区靶场；场景只影响氛围，不影响难度与成绩的可比性。
- **人形轮廓靶** —— 按头部 / 躯干 / 腿部等区域判定命中，轮廓外不记命中；附带屏外目标方向箭头与 HUD「视轴雷达」，实时显示当前靶的方位与剩余存续时间。
- **桌面 + 移动端双输入** —— 桌面端优先使用 Pointer Lock 锁定鼠标，不可用时自动降级为右键拖动转向；移动端支持触控拖动转向与独立的开火按钮。
- **训练复盘（AAR）** —— 四维评分、角度诊断、与上轮及个人最佳的对比，以及下一轮可一键采纳的「提升处方」。
- **本地存档** —— 最近 40 轮成绩与偏好设置保存在 `localStorage`，刷新或离线后仍可继续，不会上传到任何地方。
- **离线可用** —— 构建后可直接双击 `index.html` 运行，也可以通过内置的零依赖 Node 静态服务器访问。

## 快速开始

环境要求：[Node.js](https://nodejs.org/) ≥ 18（仅用于本地构建、启动与测试；游戏本体运行在浏览器中）。

```bash
npm install        # 安装开发依赖（esbuild、playwright）
npm run build      # 把 src/ 与 Three.js 打包为 dist/app.js
npm start          # 启动本地静态服务器
```

然后打开 <http://127.0.0.1:8795>。

- `dist/` 是构建产物，不纳入版本控制，**首次克隆后请先执行一次 `npm run build`**。
- 默认端口 8795，可用 `PORT=xxxx npm start` 修改；服务器只监听 `127.0.0.1`。
- 构建后再直接双击 `index.html`（`file://`）即可离线运行。
- 修改源码后重新 `npm run build` 即可；`node tools/build.mjs --no-minify` 可输出未压缩版本。

## 部署（GitHub Pages）

线上版本由 [`.github/workflows/pages.yml`](.github/workflows/pages.yml) 自动构建并发布到 GitHub Pages。

- 每次推送到 `main` 或手动触发 **Deploy GitHub Pages** 工作流时，GitHub Actions 会依次执行 `npm ci`、`npm run test:unit`、`npm run build`。
- 发布制品只包含 `index.html`、`styles.css`、构建后的 `dist/app.js` 与设计文档，由 `actions/deploy-pages` 部署；仓库中的 `dist/` 仍然不入库。
- 仓库 **Settings → Pages → Build and deployment → Source** 需设为 **GitHub Actions**。不要选 “Deploy from a branch”：源码分支里没有 `dist/app.js`，页面只会加载静态外壳，点击按钮不会有响应。
- 构建或部署失败时，在仓库 **Actions** 页查看日志；修复后重新推送或在工作流页面手动重跑。

## 操作说明

| 场景 | 操作 |
| --- | --- |
| 桌面端（原生） | 点击「进入训练场」后鼠标被锁定：移动鼠标转向，左键击发，`Esc` 暂停并释放指针 |
| 桌面端（兼容模式） | 按住右键拖动转向，左键击发 |
| 移动端 | 触摸拖动转动视角，按「开火 FIRE」按钮击发 |
| 大厅 | 鼠标点选预设与参数；聚焦预设列表后可用方向键切换卡片、`Enter` 开始训练 |

## 评分模型

满分 100 分，由四个维度加权组成（见 [`src/analysis.js`](src/analysis.js)）：

| 维度 | 权重 | 计算方式 |
| --- | --- | --- |
| 准确率 | 35% | 命中靶数 ÷ 总射击数 |
| 反应 | 35% | 平均反应时 1.6 s → 0 分，0.4 s → 100 分，线性映射 |
| 首发 | 15% | 首发命中靶数 ÷ 已完成靶数 |
| 稳定性 | 15% | 1 − 命中耗时变异系数（至少 2 个命中才计入） |

## 项目结构

```text
sightline-3d/
├── index.html                 # 单页应用外壳与各界面模板
├── styles.css                 # 视觉样式与响应式布局
├── server.mjs                 # 零依赖 Node 静态文件服务器
├── package.json
├── .github/workflows/pages.yml  # GitHub Pages：云端构建、测试与发布
├── src/
│   ├── main.js                # 应用控制器：大厅、训练循环、复盘、输入、存档
│   ├── config.js              # 训练参数、预设、校验等纯函数
│   ├── analysis.js            # 评分模型、角度诊断、历史对比、训练处方
│   ├── scene.js               # Three.js 场景、第一人称相机、枪模与命中特效
│   ├── ranges.js              # 两套程序化 3D 场景与 Canvas 贴图
│   ├── targets.js             # 人形轮廓几何与命中判定
│   ├── radar.js               # HUD 视轴雷达（Canvas 2D）
│   ├── charts.js              # 复盘报告矢量图表（纯字符串生成 SVG）
│   ├── audio.js               # Web Audio 实时合成音效
│   └── storage.js             # localStorage 本机存档
├── vendor/three.module.js     # Three.js r160（MIT）
├── tools/build.mjs            # esbuild 打包脚本
├── tests/
│   ├── analysis.test.mjs      # 单元测试：参数校验、评分、诊断、处方、存档
│   ├── smoke.mjs              # 端到端冒烟 / 回归测试（桌面 + 移动端模拟）
│   ├── pointerlock.mjs        # 有头 Chromium 真实 Pointer Lock 验证
│   └── visual.mjs             # 视觉回归：生成桌面 / 移动端截图到 shots/
└── 视准SIGHTLINE-工程复盘与设计决策.html   # 工程复盘与设计决策文档
```

## 测试

```bash
npm run test:unit         # 纯 Node 单元测试：33 项，覆盖参数校验 / 评分 / 诊断 / 处方 / 存档
npm run test:e2e          # Playwright 端到端冒烟与回归（未启动服务器时自动在 8795 端口启动）
npm run test:pointerlock  # 有头 Chromium 验证真实指针锁定路径（会短暂弹出浏览器窗口）
npm run test:visual       # 重新生成界面截图到 shots/（产物不入库）
npm test                  # 依次运行 test:unit 与 test:e2e
```

- 端到端、指针锁定与视觉测试需要 Playwright 的 Chromium；`npm install` 只安装 npm 包，若本机尚无浏览器请先运行 `npx playwright install chromium`。
- 依赖安装在非默认位置时，可用环境变量 `PLAYWRIGHT_PATH` 指向 `playwright/index.mjs`、`ESBUILD_BIN` 指向 `esbuild` 可执行文件；测试端口可用 `PORT` 覆盖。

## 隐私说明

- **零网络请求**：不加载任何 CDN、字体、图片或统计脚本，Three.js 已随仓库提供。
- **成绩只在本机**：仅写入当前浏览器的 `localStorage`（键名 `sightline.history.v1`、`sightline.prefs.v1`），没有账号体系与任何上传逻辑。
- **仓库不含个人数据**：源码、测试与脚本中不含账号、令牌、Cookie、邮箱、本机绝对路径或设备信息；构建与测试工具只从环境变量、项目本地 `node_modules` 或标准模块解析查找依赖。

## 技术栈

- 原生 JavaScript ES Modules、HTML5、CSS（无前端框架、无运行时依赖安装）
- [Three.js](https://threejs.org/) r160（WebGL，MIT License，见 `vendor/three.module.js` 文件头）
- Web Audio API 实时合成音效 · Canvas 2D 雷达 · SVG 矢量复盘图表
- Node.js 静态服务器与构建脚本 · esbuild 打包 · Playwright 自动化测试

## 设计文档

根目录的 [视准SIGHTLINE-工程复盘与设计决策.html](视准SIGHTLINE-工程复盘与设计决策.html) 记录了本项目的评分设计、场景性能策略与工程取舍，可直接用浏览器打开阅读。

## 致谢

- [Three.js](https://threejs.org/) r160 — MIT License
