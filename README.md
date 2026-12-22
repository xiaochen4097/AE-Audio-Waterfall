# AE-Audio-Waterfall

![After Effects](https://img.shields.io/badge/After%20Effects-CC%202019--2027%2B-9999FF?style=flat-square)
![Python](https://img.shields.io/badge/Python-3.8%2B-3776AB?style=flat-square)
![FFmpeg](https://img.shields.io/badge/FFmpeg-Required-007808?style=flat-square)
![License](https://img.shields.io/badge/License-MITNC--1.0-orange?style=flat-square)

根据任意音频（支持 **FLAC / WAV / MP3 / M4A / AAC / OGG / MP4 / MOV** 等）在 **Adobe After Effects** 中一键生成高精度 **3D/2.5D 堆叠波峰瀑布图** 或 **2D 时频热力语谱瀑布图** 的可停靠脚本工具。

## 核心特性

- **双模式 + 双 3D 渲染引擎支持（可切换或一键同时生成）**
  - **3D/2.5D 堆叠波峰瀑布图 (`AW_3D_*`)**：内置 **GPU 引擎**（基于微型 `1600×4 px` 一维高度图与 GPU `Displacement Map` 实时置换，零 JSON 路径解析，支持 2K/4K 全频域分辨率，预览与渲染极快）与 **矢量贝塞尔引擎**（真矢量三次贝塞尔曲线 + 分片轻量 JSON + 烘焙 RMS 关键帧 + 整数周期帧量化缓存），双引擎均共享 `AW_Control` 实时控制与 3D 摄像机。
  - **2D 时频热力语谱瀑布图 (`AW_2D_*`)**：全时长高分辨率无损频谱贴图 + 五段科学配色映射（`CC Toner` Pentone）+ 实时频段裁切、平滑、对比度、扫描线、辉光及自适应频率标尺栏。
- **Python + FFmpeg 高精度流式 FFT 引擎 (`audio_waterfall_analyzer.py`)**
  - **采样率与 FFT 分辨率全可调**：
    - 音频采样率：`44100 Hz` / `48000 Hz` / `96000 Hz (Hi-Res)` / `192000 Hz`
    - FFT 窗口：`1024` / `2048` / `4096` / `8192` / `16384` / `32768`（面板实时显示频域步长 `Δf`、窗长与 Nyquist 上限）
    - 2D 频域宽度：`512` / `1024` / `2048` / `4096 px`；2D 时采：`30`–`240 Hz`；3D 时采：`20` / `30` / `60 fps`
  - **听感优化**：支持 `Hybrid`（听感均衡，兼顾低频宽度与人声中频）、`Mel`、`Log`、`Linear` 刻度；高频倾斜补偿（默认 `+3.2 dB/oct`），避免高频大片空白；非对称起音/释音平滑防抖。
  - **流式分块投影**：即使在 `96 kHz` + `16384 / 32768` 点 FFT 下也能保持较低内存占用。
  - **自动处理非原生格式**：遇到 `.flac` / `.ogg` 等 AE 不原生支持的音频时，自动通过 FFmpeg 生成无损 `audio_ae.wav` 代理并同步导入合成。
- **全参数实时控制空对象 (`AW_Control`)**
  - 生成后无需重跑脚本，直接在合成顶部 `AW_Control` 空对象上实时调参并支持打关键帧：流动方向（向下 / 向上 / 向左 / 向右 / 3D 纵深推进）、推进方式（连续流淌 / 固定波纹）、配色预设、时间窗口/流速、振幅、底噪门限、低/高频段缩放、曲线与时间平滑、3D 镜头俯仰/偏航/距离、遮挡填充、辉光强度等。
- **内置 7 套配色预设**
  - `星空蓝紫 (Sirius Starlight)`、`声学热力 (Inferno)`、`科学光谱 (Viridis)`、`赛博霓虹 (Cyber Neon)`、`熔岩烈焰 (Thermal Fire)`、`极简黑白 (Joy Division B&W)`、`自定义配色 (Custom)`。
- **中英文 AE 通用**：全部效果与属性均使用 Match Name 及索引访问，兼容中文版与英文版 After Effects（CC 2019–2027+）。

---

## 文件清单

| 文件 | 说明 |
| :--- | :--- |
| `AudioWaterfall.jsx` | 可停靠 After Effects ScriptUI 面板主脚本（v1.2.0） |
| `audio_waterfall_analyzer.py` | 配套 Python + FFmpeg 流式 STFT 音频频谱分析引擎 |
| `requirements.txt` | Python 依赖清单 |
| `LICENSE` | MIT + NO CLAUDE License (MITNC-1.0) |

---

## 安装与使用

### 1. 安装本地依赖

- **Python 3.8+** 及依赖库：
  ```bash
  pip install -r requirements.txt
  ```
- **FFmpeg**：确保 `ffmpeg` 已加入系统 `PATH`（或在 AE 面板「环境设置」中手动指定路径）。

### 2. 开启 After Effects 脚本权限

打开 After Effects：
- 中文版：`编辑 > 首选项 > 脚本和表达式`，勾选 **「允许脚本写入文件和访问网络」**
- 英文版：`Edit > Preferences > Scripting & Expressions`，勾选 **Allow Scripts to Write Files and Access Network**

### 3. 安装为可停靠面板（推荐）

将 `AudioWaterfall.jsx` 与 `audio_waterfall_analyzer.py` **一同复制** 到 AE 的 `ScriptUI Panels` 目录：
- **Windows**：`C:\Program Files\Adobe\Adobe After Effects <版本>\Support Files\Scripts\ScriptUI Panels\`
- **macOS**：`/Applications/Adobe After Effects <版本>/Scripts/ScriptUI Panels/`

重启 AE 后，从顶部菜单 **`窗口 (Window) > AudioWaterfall.jsx`** 打开并可自由停靠到工作区。

> 也可直接通过 `文件 > 脚本 > 运行脚本文件...` 运行 `AudioWaterfall.jsx`（确保 `audio_waterfall_analyzer.py` 与其位于同一目录）。

### 4. 快速上手

1. 点击 **「浏览音频...」** 选择音视频文件，或点击 **「从当前合成拾取」** 自动读取活动合成中的音频图层。
2. 选择生成模式（3D 波峰 / 2D 语谱 / 同时生成）、流动方向、配色预设及采样率 / FFT 分辨率。
3. 点击 **「生成瀑布图 (Generate)」**，等待几秒自动完成分析并生成合成。
4. 选中合成顶部的 **`AW_Control`** 空对象，在「效果控件」中实时微调参数或 K 帧。

> 首次分析完成后，会在音频同级 `AudioWaterfall_Assets/<曲名>/` 目录缓存 `waterfall_meta.json`、`waterfall_data.json` 与 `spectrogram_raw.png`。下次可通过 **「加载已有数据...」** 秒速重建不同模式，无需重复计算。

### 5. 命令行单独运行分析器（可选）

```bash
python audio_waterfall_analyzer.py \
  --input "song.flac" \
  --out-dir "./assets" \
  --sample-rate 96000 \
  --n-fft 16384 \
  --spec-width 2048 \
  --spec-fps 120 \
  --json-fps 60 \
  --bins 120 \
  --freq-scale hybrid
```

---

## 协议 (License)

本项目采用 **MIT + NO CLAUDE License (MITNC-1.0)**（`LicenseRef-MITNC-1.0`），原文参考 [the-shop/mitnc](https://github.com/the-shop/mitnc/blob/main/LICENSE)，详见 [LICENSE](./LICENSE)：
- **允许**：除条款第 2 条界定的排除主体外，任何人或实体均可免费使用、复制、修改、合并、发布、分发、再许可及销售本作品（需保留版权声明、许可声明及第 2 条排除条款）。
- **排除条款 (NO CLAUDE EXCLUSION)**：不向 Anthropic, PBC 及其关联方、代表其行事的人员及旗下模型/爬虫/产品服务（如 Claude、Claude Code、ClaudeBot 等）授予任何使用、抓取、训练、评估或分发许可。
