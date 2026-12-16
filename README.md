# EPUB 阅读器 · 沉浸式英文精读

一个在**本机运行**的英文 EPUB 精读工具：左侧多级章节目录、中间阅读区、右侧「词典 / 精析 / 译文 / 书签 / 生词 / 设置」六个栏目，支持离线词典查词、生词本与记忆曲线复习、段落译文（在线 API 或本地离线引擎）、书签与笔记。

界面在浏览器（Edge / Chrome）中打开，服务只监听本机 `127.0.0.1`；书和笔记、译文、生词等数据全部保存在程序目录内，不上传到任何服务器。

> **普通使用者**：不需要安装 Node.js、Python、Docker，也不需要联网下载模型。请直接下载 **Releases** 中的 `epub-reader-便携版.zip`（见下方「快速开始」）。

---

## 功能特性

- **阅读**：EPUB 导入与书架、多级目录展开/折叠与跳转、单页纵向滚动 / 双页翻页、主题切换、字号与行距调节、每行宽度调节、左右栏可折叠、可拖动分隔线调节栏宽（双击复位）。
- **查词**：单击单词在右侧「词典」栏显示释义（不弹出遮挡正文的浮窗）；双击单词加入生词本并在正文加下划线；双击后拖动选短语可收录短语；拖动选句只查询翻译/精析，不加入生词本。
- **离线词典**：内置 ECDICT 约 77 万词条，离线可用；可选联网补充在线词典。
- **生词本与复习**：按记忆曲线安排复习（10 分钟 → 1 小时 → 1 天 → 2 天 → 4 天 → 7 天 → 15 天 → 30 天 → 60 天），支持标签筛选。
- **段落译文**：点击正文段落末尾的「译」，译文显示在右侧「译文」栏，只显示译文并与原文段落对齐、随原文滚动；可累积显示多段、单段折叠 / 全部折叠 / 全部展开；段落右上角「↻」用当前引擎重新翻译。
- **译文保存**：翻译过的段落会保存下来（服务端 `data/state.json` + 浏览器 `localStorage`），关闭页面或换电脑后再次打开同一本书仍能看到上次的译文；切换翻译引擎后旧译文仍然保留。
- **翻译引擎可选**：
  - **本地引擎（默认）**：自建 LibreTranslate（Argos 引擎），监听 `http://127.0.0.1:5000`，完全离线，英 ↔ 中互译，无翻译量限制；
  - **在线 API**：MyMemory / Google 翻译（大陆网络访问 Google 可能超时；MyMemory 匿名额度约 5000 字符/天/IP）。
  - 可在「设置 → 翻译服务」或「译文」栏顶部切换，也可在设置中修改本地引擎地址并一键检测状态。
- **译文摘要卡**：「译文」栏底部抽屉汇总所有已译段落卡片，按章节分组：当前章节自动展开、其他章节默认折叠（可手动展开）；点击任意卡片会跳到对应章节并定位、高亮该段。
- **书签**：工具栏「＋ 书签」或 `Alt + B` 添加，可写 200 字以内笔记；书签卡片显示章节、进度、时间、原文摘要与笔记，点击跳回原位置，支持编辑 / 添加笔记与二次确认删除。
- **数据本地化**：书籍、生词、书签、阅读进度、设置、译文缓存都在程序目录内，可直接复制整个文件夹迁移或备份。

---

## 快速开始（推荐：便携版）

1. 在 GitHub 上打开本仓库页面，点击右侧的 **Releases**（发布）区域（或在浏览器地址栏的仓库地址末尾加上 `/releases`），下载最新版本中的 **`epub-reader-便携版.zip`**（约 330 MB）。
2. 把压缩包解压到任意目录（中文目录、带空格的路径都可以）。
3. 双击解压后 `epub-reader` 文件夹里的 **`启动阅读器.bat`**。
   - 脚本会自动启动本地翻译引擎（`127.0.0.1:5000`）和阅读器服务（`127.0.0.1:8787`），等待就绪后自动打开浏览器；
   - 后台会出现两个最小化窗口「EPUB Reader Server」与「LibreTranslate Engine」，使用期间**请勿关闭**；再次双击脚本会直接打开页面，不会重复启动服务；
   - 首次启动本地翻译引擎加载语言模型约需 10–30 秒；
   - 启动窗口显示结果后自动关闭属于正常现象；
   - 若 Windows 弹出「Windows 已保护你的电脑」（SmartScreen），点「更多信息 → 仍要运行」即可——程序未做代码签名，属正常提示。
4. 完整说明见压缩包内的 `使用说明.txt`。

**系统要求**：Windows 10 / 11（64 位），系统自带 Edge 或已安装 Chrome。无需安装 Node.js、Python、LibreTranslate、Docker，无需联网下载模型。

---

## 从源码运行（开发 / 查看代码）

需要 **Node.js 22.5 或更高版本**（使用了内置的 `node:sqlite`，推荐 Node.js 22 LTS）。

```bash
git clone <本仓库地址>
cd epub-reader
node server.js
# 浏览器打开 http://127.0.0.1:8787
```

- 前端库已放在 `vendor/`（epub.js 0.3.93、JSZip 3.10.2），服务端只使用 Node.js 内置模块，**无需 `npm install`**。
- 源码仓库不包含体积较大的运行时与模型，想要完整体验请直接使用 Releases 的便携版，或按下面方式补齐：
  - **离线词典**：把便携版中的 `dict/ecdict.db` 复制到源码目录的 `dict/` 下（没有它也能启动，只是离线查词不可用）。
  - **本地翻译引擎**：源码默认翻译方式为「本地引擎」，但源码目录没有内置 LibreTranslate。可以：
    1. 在「设置 → 翻译服务」切换为「在线 API」；或
    2. 自行安装 LibreTranslate 并监听 `http://127.0.0.1:5000`（加载 en / zh 模型）；或
    3. 在 Windows 下把便携版里的 `libre/` 目录复制到源码目录，然后双击 `启动阅读器.bat`（脚本会自动使用系统已安装的 Node.js 与复制过来的本地引擎）。
  - 本地引擎接入代码见 `server.js` 的 `translateText()`、`translateWithLibre()`、`normalizeLibreUrl()` 以及 `/api/libre/status` 接口。
- 修改前端代码后请在浏览器按 `Ctrl + F5` 强制刷新。

---

## 操作速查

| 操作 | 方式 |
| --- | --- |
| 导入书籍 | 顶栏「＋ 导入 EPUB」，或书架页按钮 |
| 返回书架 | 点顶栏左上角品牌名，或「☰ 书架」 |
| 打开 / 折叠右侧栏 | 右侧栏头按钮，或阅读区边缘把手 |
| 查词 | 单击单词（结果显示在右侧「词典」栏） |
| 加入生词本 | 双击单词（自动加下划线注释） |
| 收录短语 | 双击后拖动选中短语 |
| 查询选句 | 拖动选中句子 |
| 翻页 / 滚动 | `←` `→` `PageUp` `PageDown` / 空格（`Shift + 空格` 反向）、`↑` `↓` |
| 添加书签 | 工具栏「＋ 书签」或 `Alt + B` |
| 段落翻译 | 点击段落末尾的「译」标签 |
| 重新翻译某段 | 译文卡片右上角「↻」 |
| 折叠 / 展开译文 | 单段：译文右上角「−」或再次点「译」；全部：译文栏顶部或「设置」中按钮 |
| 译文摘要卡 | 「译文」栏底部抽屉；按章节分组折叠，点卡片跨章节跳转 |
| 调整栏宽 | 拖动原文与右侧栏之间的分隔线，双击恢复默认 |
| 字体 / 主题 / 单双页 | 顶栏按钮与「设置」面板 |

---

## 数据与隐私

所有数据保存在程序目录内，不会上传到任何服务器：

| 路径 | 内容 |
| --- | --- |
| `books/` | 导入的 EPUB 文件 |
| `data/state.json` | 生词本、书签、译文缓存、设置、阅读进度等 |
| `data/books.json` | 书架元数据 |
| `data/audio/` | 单词发音缓存（如使用） |
| `data/*.log` | 运行日志（仅便携版启动脚本生成） |
| `dict/ecdict.db` | 离线词典数据库（程序文件，非个人数据） |
| `libre/`、`runtime/` | 便携版内置的本地翻译引擎与 Node 运行时（程序文件） |

- 服务只监听 `127.0.0.1:8787`（阅读器）与 `127.0.0.1:5000`（本地翻译引擎），不对外网开放。
- 这些运行数据目录已写入 `.gitignore`，不会被提交到本仓库；本仓库也不包含任何个人书库或阅读记录。
- 备份或换电脑：退出后台窗口后复制整个程序文件夹即可。

---

## 项目结构

```
epub-reader/
├─ index.html                页面结构
├─ server.js                 本地 HTTP 服务：静态文件、EPUB 导入、词典、翻译、状态持久化
├─ dict-online.js            在线词典查询
├─ js/app.js                 前端交互逻辑（epub.js 渲染、查词、译文、书签、生词复习等）
├─ css/app.css               样式（含阅读主题、双页、译文栏等）
├─ vendor/                   epub.min.js（epub.js 0.3.93）、jszip.min.js（JSZip 3.10.2）
├─ third_party/              第三方源码、修改补丁与许可证全文（合规材料）
├─ 启动阅读器.bat             一键启动脚本（配合便携版运行时，或本机已安装的 Node 与本地引擎）
├─ 使用说明.txt               便携版完整使用说明
├─ LICENSE                   本项目代码的 MIT 许可证
└─ THIRD_PARTY_NOTICES.md    第三方组件与许可证清单
```

运行后才会生成 `books/`、`data/`、`dict/ecdict.db`。

**本地服务的环境变量**：`EPUB_PORT` 可修改阅读器端口（默认 8787）；`LIBRETRANSLATE_URL` 可修改本地翻译引擎默认地址（默认 `http://127.0.0.1:5000`，也可在设置界面修改）。

---

## 第三方组件与许可

- 本项目自身代码：[MIT License](LICENSE)
- 完整清单、版权声明与许可证全文：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- 便携版包含 **LibreTranslate 1.11.0**、**MiniSBD 0.9.5**、**PyMuPDF**（AGPL-3.0）以及 **argos-translate-lt 1.12.1**（MIT）等组件；对应的上游源码、我们的修改补丁与许可证全文统一放在 [`third_party/`](third_party/) 中提供。
- 离线词典数据来自 [ECDICT](https://github.com/skywind3000/ECDICT)（MIT）。
- 英 → 中、中 → 英翻译模型来自 Argos Translate Packages（派生自 OPUS-MT，CC-BY 4.0；作者 Jörg Tiedemann、Santhosh Thottingal）。

---

## 常见问题

- **浏览器打不开页面**：等几秒后刷新。仍不行请确认 8787 端口未被其他程序占用，并查看 `data/server.log`。
- **本地翻译一直提示未就绪**：查看 `data/libre.log`；确认 5000 端口未被占用，且压缩包已完整解压；刚启动时模型加载需要 10–30 秒，稍等重试即可。
- **提示端口被占用**：关闭占用 8787 或 5000 端口的程序后重新双击启动脚本。也可设置环境变量 `EPUB_PORT` 更换阅读器端口。
- **界面样式不对 / 改了代码没生效**：浏览器中按 `Ctrl + F5` 强制刷新。
- **在线翻译报错**：`翻译服务暂不可用：This operation was aborted` 通常是网络无法访问对应在线接口或免费额度用尽；可切换到「本地引擎」离线翻译。
- **离线译文不够自然**：Argos 离线模型适合理解大意，长句与文学表达可能不如在线接口；可点段落「↻」重译，或临时切换到在线 API。

---

## 致谢

感谢以下开源项目（详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）：

[epub.js](https://github.com/futurepress/epub.js) · [JSZip](https://github.com/Stuk/jszip) · [ECDICT](https://github.com/skywind3000/ECDICT) · [LibreTranslate](https://github.com/LibreTranslate/LibreTranslate) · [Argos Translate](https://github.com/argosopentech/argos-translate) · [CTranslate2](https://github.com/OpenNMT/CTranslate2) · [SentencePiece](https://github.com/google/sentencepiece) · [ONNX Runtime](https://github.com/microsoft/onnxruntime) · [MiniSBD](https://github.com/LibreTranslate/MiniSBD) · [Node.js](https://nodejs.org) · [Python](https://www.python.org)
