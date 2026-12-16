# 第三方组件与许可证声明（THIRD_PARTY_NOTICES）

本文件适用于 **EPUB 阅读器** 源码仓库以及 **便携版发行包**（`epub-reader-便携版.zip`）。
本项目自身编写的代码采用 [MIT License](LICENSE)，但发行包中包含的下列第三方组件适用其各自的许可证。
完整许可证全文见 [`third_party/licenses/`](third_party/licenses/)，对应源码与修改补丁见 [`third_party/`](third_party/)。

> 说明：本文件是尽我们所能整理的合规材料，不构成法律意见。若你是权利人或发现遗漏、错误，欢迎通过 Issue 指出，我们会尽快更正。

---

## 一、AGPL-3.0 组件与对应源码

便携版包含以下采用 **GNU Affero General Public License v3.0（AGPL-3.0）** 的组件，我们按其要求提供许可证全文与对应源码：

| 组件 | 版本 | 版权 / 作者 | 是否修改 | 对应源码位置 |
| --- | --- | --- | --- | --- |
| **LibreTranslate** | 1.11.0 | LibreTranslate 贡献者（Piero Toffanin 等） | 否 | `third_party/sources/LibreTranslate-1.11.0.tar.gz`；上游 <https://github.com/LibreTranslate/LibreTranslate/tree/v1.11.0> |
| **MiniSBD** | 0.9.5 | LibreTranslate 贡献者 | **是**（`minisbd/models.py`，见补丁 0002） | `third_party/sources/minisbd-0.9.5.tar.gz` + `third_party/patches/0002-minisbd-cache-dir-env.patch`；上游 <https://github.com/LibreTranslate/MiniSBD/tree/v0.9.5> |
| **LexiLang** | 1.0.7 | Piero Toffanin | 否 | `third_party/sources/lexilang-1.0.7.tar.gz`；上游 <https://github.com/LibreTranslate/LexiLang> |
| **argos-translate-files** | 1.4.4 | S. Thuret / LibreTranslate 贡献者 | 否 | `third_party/sources/argos_translate_files-1.4.4-py3-none-any.whl`（纯 Python，wheel 内即源码）；上游 <https://github.com/LibreTranslate/argos-translate-files/tree/v1.4.4> |
| **PyMuPDF** | 1.28.2 | Artifex Software, Inc. | 否 | 源码包（约 88 MB）未随仓库提供，官方获取地址：`https://files.pythonhosted.org/packages/a3/fb/b6761fa2d5266f2cdb24c3b91f4023070ab7848381417678e7a289a1d52a/pymupdf-1.28.2.tar.gz`；上游 <https://github.com/pymupdf/PyMuPDF> |

**完整对应源码的获取方法**：便携版对应的上游源码即上表所列源码包；其中被修改的两个组件，按 [`third_party/README.md`](third_party/README.md) 中的命令解压并应用 `third_party/patches/` 下的补丁（`patch -p1 < ../patches/xxxx.patch`），即可得到与发行包中完全一致的对应源码。这两处修改仅为 Windows 中文路径兼容与便携缓存目录支持，未改变功能逻辑。

**许可证全文**：`third_party/licenses/AGPL-3.0.txt`（便携版内为 `licenses/AGPL-3.0.txt`）。

---

## 二、其他主要组件

| 组件 | 版本 | 许可证 | 版权 / 署名 | 许可证全文 |
| --- | --- | --- | --- | --- |
| **argos-translate-lt**（Argos Translate） | 1.12.1 | MIT | Copyright (c) 2020 Argos Open Technologies, LLC | `MIT-argos-translate.txt` |
| **CTranslate2** | 4.5.0 | MIT | Copyright (c) 2018- SYSTRAN；2019- The OpenNMT Authors | `MIT-ctranslate2.txt` |
| **SentencePiece** | 0.2.3 | Apache-2.0 | Copyright 2018 Google Inc. | `Apache-2.0-sentencepiece.txt` |
| **ONNX Runtime** | 1.20.1 | MIT | Copyright (c) Microsoft Corporation | `MIT-onnxruntime.txt` |
| **Argos 翻译模型** `translate-en_zh-1_9`、`translate-zh_en-1_9` | 1.9 | CC-BY 4.0（派生自 OPUS-MT） | Jörg Tiedemann、Santhosh Thottingal | `CC-BY-4.0.txt` |
| **ECDICT** 词典数据 | 0.0.4（CSV 数据） | MIT | Copyright (c) 2025 Linwei | `MIT-ecdict.txt` |
| **epub.js** | 0.3.93 | BSD-2-Clause | Copyright (c) 2013, FuturePress | `BSD-2-Clause-epubjs.txt` |
| **JSZip** | 3.10.2 | MIT 或 GPL-3.0（双许可，本项目按 MIT 使用） | Copyright (c) 2009-2016 Stuart Knightley | `JSZip-LICENSE.markdown` |
| **Node.js**（便携版运行时） | 22.23.4 | MIT 及第三方组件声明 | Copyright Node.js contributors | `Node.js-LICENSE.txt` |
| **Python**（嵌入式运行时） | 3.10.9 | PSF License 2.0 | Copyright (c) Python Software Foundation | `PSF-Python-3.10-LICENSE.txt` |

### 翻译模型署名（CC-BY 4.0）

- 模型：Argos Translate Packages `translate-en_zh-1_9`、`translate-zh_en-1_9`
- 作者：**Jörg Tiedemann**、**Santhosh Thottingal**
- 文献：*OPUS-MT — Building open translation services for the World*，Proceedings of the 22nd Annual Conference of the European Association for Machine Translation (EAMT)，2020，Lisbon, Portugal
- 许可证：<https://creativecommons.org/licenses/by/4.0/>（全文见 `CC-BY-4.0.txt`）
- 每个模型目录内的 `README.md`、`metadata.json` 随模型文件一并保留。

---

## 三、便携版内全部 Python 依赖清单

以下为便携版 `libre/python/Lib/site-packages/` 中随附的 Python 包（许可证字段取自各包 `METADATA`）。各包的详细许可证与版权信息保留在对应 `*.dist-info/` 目录中。

| 包名 | 版本 | 许可证 |
| --- | --- | --- |
| apscheduler | 3.11.2 | MIT |
| argos-translate-files | 1.4.4 | AGPL-3.0（上游仓库声明；METADATA 未填写） |
| argos-translate-lt | 1.12.1 | MIT |
| async-timeout | 5.0.1 | Apache-2.0 |
| Babel | 2.19.0 | BSD-3-Clause |
| beautifulsoup4 | 4.9.3 | MIT |
| certifi | 2026.11.20 | MPL-2.0 |
| chardet | 7.7.0 | 0BSD |
| charset-normalizer | 3.5.3 | MIT |
| click | 8.5.1 | BSD-3-Clause |
| cloudpickle | 3.1.3 | BSD-3-Clause |
| colorama | 0.4.6 | BSD-3-Clause |
| coloredlogs | 15.0.1 | MIT |
| commonmark | 0.9.2 | BSD-3-Clause |
| CTranslate2 | 4.5.0 | MIT |
| Deprecated | 1.3.1 | MIT |
| expiringdict | 1.2.2 | Apache-2.0 |
| filelock | 4.1.0 | MIT |
| Flask | 2.2.5 | BSD-3-Clause |
| Flask-Babel | 3.1.0 | BSD-3-Clause |
| Flask-Limiter | 2.6.3 | MIT |
| flask-swagger-ui | 4.11.1 | MIT |
| flatbuffers | 26.12.11 | Apache-2.0 |
| humanfriendly | 10.1 | MIT |
| idna | 3.22 | BSD-3-Clause |
| itsdangerous | 2.1.2 | BSD-3-Clause |
| Jinja2 | 3.1.6 | BSD-3-Clause |
| joblib | 1.6.0 | BSD-3-Clause |
| LexiLang | 1.0.7 | AGPL-3.0-or-later |
| LibreTranslate | 1.11.0 | AGPL-3.0 |
| limits | 5.8.0 | MIT |
| lxml | 6.2.1 | BSD-3-Clause |
| MarkupSafe | 3.0.4 | BSD-3-Clause |
| MiniSBD | 0.9.5 | AGPL-3.0 |
| mpmath | 1.3.0 | BSD-3-Clause |
| NumPy | 1.26.4 | BSD-3-Clause |
| onnxruntime | 1.20.1 | MIT |
| packaging | 23.1 | Apache-2.0 / BSD-2-Clause |
| polib | 1.1.1 | MIT |
| prometheus-client | 0.15.0 | Apache-2.0 |
| protobuf | 7.37.0 | BSD-3-Clause |
| Pygments | 2.21.0 | BSD-2-Clause |
| PyMuPDF | 1.28.2 | AGPL-3.0 或 Artifex 商业许可（双许可） |
| pyreadline3 | 3.5.6 | BSD-3-Clause |
| pytz | 2026.6 | MIT |
| PyYAML | 6.0.5 | MIT |
| redis | 4.4.4 | MIT |
| regex | 2026.9.29 | Apache-2.0 AND CNRI-Python |
| requests | 2.31.0 | Apache-2.0 |
| rich | 12.6.0 | MIT |
| sacremoses | 0.1.1 | MIT |
| sentencepiece | 0.2.3 | Apache-2.0 |
| setuptools | 65.5.0 | MIT |
| six | 1.17.0 | MIT |
| soupsieve | 2.10 | MIT |
| tqdm | 4.70.2 | MPL-2.0 AND MIT |
| typing_extensions | 4.16.0 | PSF-2.0 |
| tzdata | 2026.6 | Apache-2.0 |
| tzlocal | 5.4.5 | MIT |
| urllib3 | 2.8.1 | MIT |
| waitress | 2.1.2 | ZPL-2.1 |
| Werkzeug | 2.3.8 | BSD-3-Clause |
| wrapt | 2.5.2 | BSD-2-Clause |

---

## 四、其他第三方服务（仅程序运行时访问，不随程序分发）

- **MyMemory Translation API**（<https://mymemory.translated.net>）：在线翻译选项之一，受其服务条款与免费额度限制。
- **Google 翻译非官方接口**（`translate.googleapis.com`）：在线翻译选项之一。
- **在线词典接口**：由 `dict-online.js` 调用，仅在开启在线词典时使用。

以上服务仅在用户主动使用对应功能时由本机发起网络请求，程序不包含其任何代码或数据。
