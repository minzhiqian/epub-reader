# third_party —— 第三方源码、修改补丁与许可证

本目录用于满足开源许可证（尤其是 AGPL-3.0）的源码提供与署名要求。**普通用户请直接使用 Releases 中的便携版，无需关心本目录。**

## 目录结构

```
third_party/
├─ sources/    上游对应源码包（未修改的原始文件）
├─ patches/    我们对上游源码所做的修改补丁
└─ licenses/   主要第三方组件的许可证全文
```

## 源码包清单（sources/）

| 文件 | 项目 | 版本 | 许可证 | 是否修改 |
| --- | --- | --- | --- | --- |
| `LibreTranslate-1.11.0.tar.gz` | [LibreTranslate](https://github.com/LibreTranslate/LibreTranslate) | 1.11.0 | AGPL-3.0 | 未修改 |
| `minisbd-0.9.5.tar.gz` | [MiniSBD](https://github.com/LibreTranslate/MiniSBD) | 0.9.5 | AGPL-3.0 | **已修改**（见补丁 0002） |
| `lexilang-1.0.7.tar.gz` | [LexiLang](https://github.com/LibreTranslate/LexiLang) | 1.0.7 | AGPL-3.0-or-later | 未修改 |
| `argos_translate_files-1.4.4-py3-none-any.whl` | [argos-translate-files](https://github.com/LibreTranslate/argos-translate-files) | 1.4.4 | AGPL-3.0 | 未修改（纯 Python 包，wheel 内即源码） |
| `argos_translate_lt-1.12.1.tar.gz` | [argos-translate](https://github.com/argosopentech/argos-translate)（PyPI: argos-translate-lt） | 1.12.1 | MIT | **已修改**（见补丁 0001） |

> **PyMuPDF 1.28.2**（AGPL-3.0 或 Artifex 商业许可，双许可）也包含在便携版中，其代码未做任何修改。
> 由于其源码包约 88 MB，未随仓库提供，请从官方渠道获取对应版本源码：
> - PyPI 源码包：`https://files.pythonhosted.org/packages/a3/fb/b6761fa2d5266f2cdb24c3b91f4023070ab7848381417678e7a289a1d52a/pymupdf-1.28.2.tar.gz`
> - 或 GitHub 仓库：<https://github.com/pymupdf/PyMuPDF>（版本 1.28.2 对应标签）

## 我们对上游源码的修改（patches/）

便携版为保证在 Windows 中文 / 空格路径与便携目录下可用，仅修改了以下两个文件，其余上游代码保持原样：

### 1. `0001-argos-translate-tokenizer-non-ascii-path.patch`

- 目标：`argostranslate/tokenizer.py`（argos-translate-lt 1.12.1）
- 原因：`sentencepiece` 的 C++ 接口在 Windows 下无法打开包含非 ASCII 字符的路径，导致程序放在中文或含空格目录时翻译加载模型失败。
- 改动：优先用 Python 读取模型文件字节，再通过 `SentencePieceProcessor(model_proto=...)` 反序列化；异常时回退原逻辑。

应用方式：

```bash
tar xzf sources/argos_translate_lt-1.12.1.tar.gz
cd argos_translate_lt-1.12.1
patch -p1 < ../patches/0001-argos-translate-tokenizer-non-ascii-path.patch
```

### 2. `0002-minisbd-cache-dir-env.patch`

- 目标：`minisbd/models.py`（minisbd 0.9.5）
- 原因：MiniSBD 默认把分句模型下载到系统用户目录（`%LOCALAPPDATA%\Cache\minisbd`），便携版需要把模型固定放在程序目录内，实现完全离线、可整目录迁移。
- 改动：`cache_dir` 优先读取环境变量 `MINISBD_CACHE_DIR`，未设置时保持原默认路径。

应用方式：

```bash
tar xzf sources/minisbd-0.9.5.tar.gz
cd minisbd-0.9.5
patch -p1 < ../patches/0002-minisbd-cache-dir-env.patch
```

便携版启动脚本 `启动阅读器.bat` 中相应设置了：

```
ARGOS_PACKAGES_DIR=%APP_DIR%\libre\models
MINISBD_CACHE_DIR=%APP_DIR%\libre\minisbd
XDG_DATA_HOME / XDG_CONFIG_HOME / XDG_CACHE_HOME=%APP_DIR%\libre\{data,config,cache}
```

## 许可证全文（licenses/）

| 文件 | 对应许可证 | 适用组件（示例） |
| --- | --- | --- |
| `AGPL-3.0.txt` | GNU AGPL v3.0 | LibreTranslate、MiniSBD、LexiLang、argos-translate-files、PyMuPDF |
| `CC-BY-4.0.txt` | Creative Commons Attribution 4.0 | Argos 翻译模型（派生自 OPUS-MT） |
| `MIT-argos-translate.txt` | MIT | argos-translate-lt |
| `MIT-ctranslate2.txt` | MIT | CTranslate2 |
| `MIT-onnxruntime.txt` | MIT | ONNX Runtime |
| `MIT-ecdict.txt` | MIT | ECDICT 词典数据 |
| `Apache-2.0-sentencepiece.txt` | Apache-2.0 | SentencePiece |
| `BSD-2-Clause-epubjs.txt` | BSD-2-Clause | epub.js |
| `JSZip-LICENSE.markdown` | MIT / GPL-3.0 双许可（按 MIT 使用） | JSZip |
| `PSF-Python-3.10-LICENSE.txt` | PSF License 2.0 | 嵌入式 Python 3.10 |
| `Node.js-LICENSE.txt` | MIT 及第三方组件声明 | Node.js 运行时 |

便携版中其余 Python 传递依赖（Flask、NumPy、Werkzeug、Jinja2 等）的许可证与版权信息保留在 `libre/python/Lib/site-packages/*.dist-info/` 内（METADATA、licenses 目录等）；完整清单见仓库根目录的 `THIRD_PARTY_NOTICES.md`。

## 翻译模型署名

Argos 英→中（`translate-en_zh-1_9`）与中→英（`translate-zh_en-1_9`）模型的原始来源为 OPUS-MT，按 **CC-BY 4.0** 许可使用：

- 作者：Jörg Tiedemann、Santhosh Thottingal
- 文献：*OPUS-MT — Building open translation services for the World*，Proceedings of the 22nd Annual Conference of the European Association for Machine Translation (EAMT)，2020，Lisbon, Portugal
- 每个模型目录下的 `README.md` 与 `metadata.json` 随模型一并保留。
