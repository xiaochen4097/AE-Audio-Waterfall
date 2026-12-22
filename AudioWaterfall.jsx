/*
 * AudioWaterfall.jsx
 * ============================================================================
 * Audio Waterfall Plot Generator for Adobe After Effects (CC 2019 - 2027+)
 *
 * Features:
 *   - Dual Mode:
 *       1) 3D / 2.5D Stacked Ridge Waterfall (Joy Division / Pulsar / 3D Terrain)
 *       2) 2D Spectrogram Heatmap Waterfall (SDR / Acoustic Time-Frequency)
 *       3) Generate Both Modes at once
 *   - Powered by companion Python + FFmpeg FFT analyzer (audio_waterfall_analyzer.py):
 *       - Supports FLAC / WAV / MP3 / M4A / AAC / OGG / MP4 / MOV & more
 *       - Perceptual frequency mapping (Hybrid Bark-like, Mel, Log, Linear)
 *       - Spectral tilt boost, robust dB range, asymmetric attack/release smoothing
 *       - Auto WAV proxy for non-AE-native formats (e.g. FLAC)
 *   - Dockable ScriptUI Panel (put in Scripts/ScriptUI Panels) OR Run Script File
 *   - Full real-time Control Null (AW_Control) with keyframeable parameters
 *   - Bilingual-safe (100% Match Names & indexed property access for CN/EN AE)
 *
 * Install:
 *   Copy AudioWaterfall.jsx and audio_waterfall_analyzer.py into:
 *     <After Effects>/Support Files/Scripts/ScriptUI Panels/
 *   Enable: Edit > Preferences > Scripting & Expressions >
 *           "Allow Scripts to Write Files and Access Network"
 * ============================================================================
 */

(function (thisObj) {
    "use strict";

    var SCRIPT_NAME = "Audio Waterfall 音频瀑布图";
    var SCRIPT_VERSION = "1.2.0";
    var SETTINGS_SECTION = "AudioWaterfall_AE_v1";

    // ------------------------------------------------------------------------
    // ES3 Utilities & Pure-ASCII Safe JSON Serializer / Parser
    // ------------------------------------------------------------------------
    function trimStr(s) {
        return String(s || "").replace(/^\s+|\s+$/g, "");
    }

    function clampNum(v, lo, hi) {
        if (isNaN(v)) return lo;
        return v < lo ? lo : (v > hi ? hi : v);
    }

    function pad2(n) {
        return n < 10 ? "0" + n : "" + n;
    }

    function escapeJsonString(str) {
        var out = '"';
        var i, ch, code, hex;
        for (i = 0; i < str.length; i++) {
            ch = str.charAt(i);
            code = str.charCodeAt(i);
            if (ch === '"') out += '\\"';
            else if (ch === '\\') out += '\\\\';
            else if (ch === '\b') out += '\\b';
            else if (ch === '\f') out += '\\f';
            else if (ch === '\n') out += '\\n';
            else if (ch === '\r') out += '\\r';
            else if (ch === '\t') out += '\\t';
            else if (code < 0x20 || code > 0x7E) {
                hex = code.toString(16);
                while (hex.length < 4) hex = "0" + hex;
                out += "\\u" + hex;
            } else {
                out += ch;
            }
        }
        return out + '"';
    }

    function jsonStringify(val) {
        if (val === null || val === undefined) return "null";
        var t = typeof val;
        if (t === "number") return isFinite(val) ? String(val) : "null";
        if (t === "boolean") return val ? "true" : "false";
        if (t === "string") return escapeJsonString(val);
        if (val instanceof Array) {
            var arrParts = [];
            for (var i = 0; i < val.length; i++) {
                arrParts.push(jsonStringify(val[i]));
            }
            return "[" + arrParts.join(",") + "]";
        }
        if (t === "object") {
            var objParts = [];
            for (var k in val) {
                if (val.hasOwnProperty(k) && val[k] !== undefined && typeof val[k] !== "function") {
                    objParts.push(escapeJsonString(k) + ":" + jsonStringify(val[k]));
                }
            }
            return "{" + objParts.join(",") + "}";
        }
        return "null";
    }

    function jsonParse(text) {
        var s = trimStr(text);
        if (!s) throw new Error("Empty JSON input");
        // Strip UTF-8 BOM if present
        if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
        return eval("(" + s + ")");
    }

    function readTextFile(fileObj) {
        if (!fileObj.exists) return null;
        fileObj.encoding = "UTF-8";
        if (!fileObj.open("r")) return null;
        var content = fileObj.read();
        fileObj.close();
        return content;
    }

    function writeTextFile(fileObj, content) {
        if (fileObj.parent && !fileObj.parent.exists) {
            fileObj.parent.create();
        }
        fileObj.encoding = "UTF-8";
        if (!fileObj.open("w")) {
            throw new Error("无法写入文件: " + fileObj.fsName);
        }
        fileObj.write(content);
        fileObj.close();
    }

    function sanitizeFolderName(name) {
        var s = String(name || "waterfall").replace(/[<>:"\/\\|?*\x00-\x1F]+/g, "_");
        s = trimStr(s).replace(/\.+$/, "");
        return s.length > 0 ? s : "waterfall";
    }

    function isWindows() {
        return $.os.indexOf("Windows") !== -1;
    }

    function hasNetworkSecurityEnabled() {
        try {
            return app.preferences.getPrefAsLong("Main Pref Section", "Pref_SCRIPTING_FILE_NETWORK_SECURITY") === 1;
        } catch (e) {
            return true;
        }
    }

    function getSetting(key, defVal) {
        try {
            if (app.settings.haveSetting(SETTINGS_SECTION, key)) {
                return app.settings.getSetting(SETTINGS_SECTION, key);
            }
        } catch (e) {}
        return defVal;
    }

    function saveSetting(key, val) {
        try {
            app.settings.saveSetting(SETTINGS_SECTION, key, String(val));
        } catch (e) {}
    }

    function getScriptDir() {
        try {
            var f = new File($.fileName);
            if (f.exists && f.parent) return f.parent;
        } catch (e) {}
        return Folder.current;
    }

    function findAnalyzerScript(customPath) {
        if (customPath) {
            var cf = new File(customPath);
            if (cf.exists) return cf;
        }
        var dir = getScriptDir();
        var f1 = new File(dir.fsName + "/audio_waterfall_analyzer.py");
        if (f1.exists) return f1;
        var f2 = new File(dir.fsName + "/AudioWaterfall_AE/audio_waterfall_analyzer.py");
        if (f2.exists) return f2;
        return null;
    }

    // ------------------------------------------------------------------------
    // Preset & Dropdown Option Lists (Clean labels without parenthetical notes)
    // ------------------------------------------------------------------------
    var ENGINE_3D_ITEMS = [
        "GPU 引擎",
        "矢量贝塞尔引擎"
    ];

    var PALETTE_ITEMS = [
        "星空蓝紫",
        "声学热力",
        "科学光谱",
        "赛博霓虹",
        "熔岩烈焰",
        "极简黑白",
        "自定义配色"
    ];

    var MODE_ITEMS = [
        "3D/2.5D 堆叠波峰瀑布图",
        "2D 热力语谱瀑布图",
        "同时生成两种模式"
    ];

    var DIR_2D_ITEMS = [
        "向下瀑布",
        "向上推进",
        "向左滚动",
        "向右滚动"
    ];

    var DIR_3D_ITEMS = [
        "3D 向远方退去",
        "3D 向镜头推进",
        "2.5D 垂直向下瀑布",
        "2.5D 垂直向上推进",
        "3D 横向舞台滚动"
    ];

    var FLOW_3D_ITEMS = [
        "连续流淌推进",
        "固定层叠波纹"
    ];

    var COLOR_3D_ITEMS = [
        "深度渐变 + 能量高亮",
        "纯深度渐变",
        "纯能量响应",
        "纯色线稿"
    ];

    var FREQ_SCALE_ITEMS = [
        "听感均衡 Hybrid",
        "Mel 梅尔刻度",
        "Log 对数刻度",
        "Linear 线性刻度"
    ];

    var FREQ_SCALE_KEYS = ["hybrid", "mel", "log", "linear"];

    var SAMPLE_RATE_ITEMS = [
        "44100 Hz",
        "48000 Hz",
        "96000 Hz",
        "192000 Hz"
    ];
    var SAMPLE_RATE_VALS = [44100, 48000, 96000, 192000];

    var FFT_SIZE_ITEMS = [
        "1024",
        "2048",
        "4096",
        "8192",
        "16384",
        "32768"
    ];
    var FFT_SIZE_VALS = [1024, 2048, 4096, 8192, 16384, 32768];

    var SPEC_WIDTH_ITEMS = [
        "512 px",
        "1024 px",
        "2048 px",
        "4096 px"
    ];
    var SPEC_WIDTH_VALS = [512, 1024, 2048, 4096];

    var SPEC_FPS_ITEMS = ["30 Hz", "60 Hz", "120 Hz", "240 Hz"];
    var SPEC_FPS_VALS = [30, 60, 120, 240];

    var JSON_FPS_ITEMS = ["20 fps", "30 fps", "60 fps"];
    var JSON_FPS_VALS = [20, 30, 60];

    // Lazy single-palette selector snippet for AE expressions (avoids allocating all 30 color arrays per ridge!)
    var PALETTE_PICKER_EXPR = [
        'function pickPalette(p) {',
        '  if (p === 2) return [[0.005,0.002,0.020,1],[0.260,0.040,0.410,1],[0.735,0.215,0.330,1],[0.988,0.645,0.040,1],[0.988,0.998,0.645,1]];',
        '  if (p === 3) return [[0.045,0.020,0.120,1],[0.230,0.320,0.545,1],[0.130,0.565,0.550,1],[0.370,0.790,0.380,1],[0.992,0.906,0.145,1]];',
        '  if (p === 4) return [[0.015,0.008,0.035,1],[0.520,0.040,0.420,1],[0.950,0.150,0.580,1],[0.080,0.920,0.980,1],[0.950,1.000,1.000,1]];',
        '  if (p === 5) return [[0.015,0.005,0.005,1],[0.450,0.030,0.020,1],[0.920,0.280,0.030,1],[1.000,0.750,0.120,1],[1.000,0.980,0.880,1]];',
        '  if (p === 6) return [[0.000,0.000,0.000,1],[0.250,0.250,0.250,1],[0.580,0.580,0.580,1],[0.850,0.850,0.850,1],[1.000,1.000,1.000,1]];',
        '  return [[0.015,0.020,0.065,1],[0.095,0.125,0.360,1],[0.210,0.460,0.880,1],[0.480,0.840,1.000,1],[0.960,0.985,1.000,1]];',
        '}'
    ].join("\n");

    // ------------------------------------------------------------------------
    // Python + FFmpeg Bridge (Bulletproof Windows Unicode Handling!)
    // ------------------------------------------------------------------------
    function runPythonAnalyzer(jobCfg, pythonExe, analyzerFile) {
        if (!hasNetworkSecurityEnabled()) {
            throw new Error(
                "未开启脚本文件/网络访问权限。\n请前往：编辑 > 首选项 > 脚本和表达式\n勾选「允许脚本写入文件和访问网络」，然后重试。"
            );
        }
        if (!analyzerFile || !analyzerFile.exists) {
            throw new Error("未找到配套分析脚本 audio_waterfall_analyzer.py。\n请确保它与 AudioWaterfall.jsx 位于同一目录，或在环境设置中手动指定。");
        }

        // Stage runner + job JSON in pure-ASCII Temp directory so Windows cmd.exe never mangles Unicode paths
        var tmpDir = new Folder(Folder.temp.fsName + "/ae_audio_waterfall_tmp");
        if (!tmpDir.exists) tmpDir.create();

        var runnerFile = new File(tmpDir.fsName + "/analyzer_runner.py");
        if (!analyzerFile.copy(runnerFile.fsName)) {
            // Fallback copy by read/write
            var pySrc = readTextFile(analyzerFile);
            if (!pySrc) throw new Error("无法读取分析脚本: " + analyzerFile.fsName);
            writeTextFile(runnerFile, pySrc);
        }

        var jobFile = new File(tmpDir.fsName + "/job.json");
        var resultFile = new File(tmpDir.fsName + "/result.json");
        if (resultFile.exists) {
            try { resultFile.remove(); } catch (e) {}
        }

        jobCfg.result_path = resultFile.fsName;
        writeTextFile(jobFile, jsonStringify(jobCfg));

        var pyBin = trimStr(pythonExe || "python");
        var cmd;
        if (isWindows()) {
            cmd = 'cmd /c ""' + pyBin + '" -X utf8 "' + runnerFile.fsName + '" --job "' + jobFile.fsName + '" --result "' + resultFile.fsName + '" 2>&1"';
        } else {
            cmd = '"' + pyBin + '" -X utf8 "' + runnerFile.fsName + '" --job "' + jobFile.fsName + '" --result "' + resultFile.fsName + '" 2>&1';
        }

        var stdout = system.callSystem(cmd);
        var resText = readTextFile(resultFile);
        if (!resText) {
            throw new Error("Python 分析器未返回结果。\n命令输出：\n" + String(stdout).slice(0, 800));
        }

        var resObj = jsonParse(resText);
        if (!resObj || !resObj.ok) {
            throw new Error("音频分析失败：\n" + (resObj && resObj.error ? resObj.error : stdout));
        }
        return resObj;
    }

    function testEnvironment(pythonExe, ffmpegExe) {
        if (!hasNetworkSecurityEnabled()) {
            return {
                ok: false,
                message: "请先在 AE 首选项中开启「允许脚本写入文件和访问网络」（编辑 > 首选项 > 脚本和表达式）。"
            };
        }
        var pyBin = trimStr(pythonExe || "python");
        var ffBin = trimStr(ffmpegExe || "ffmpeg");
        var pyQ = (pyBin.indexOf(" ") !== -1) ? ('"' + pyBin + '"') : pyBin;
        var ffQ = (ffBin.indexOf(" ") !== -1) ? ('"' + ffBin + '"') : ffBin;
        var pyCmd = isWindows()
            ? (pyQ + ' -c "import sys, numpy, PIL; print(sys.version.split()[0], numpy.__version__, PIL.__version__)"')
            : ('"' + pyBin + '" -c "import sys, numpy, PIL; print(sys.version.split()[0], numpy.__version__, PIL.__version__)" 2>&1');
        var ffCmd = isWindows()
            ? (ffQ + ' -version')
            : ('"' + ffBin + '" -version 2>&1');

        var pyOut = trimStr(system.callSystem(pyCmd));
        var ffOut = trimStr(system.callSystem(ffCmd)).split(/[\r\n]+/)[0] || "";
        var pyOk = /^\d+\.\d+/.test(pyOut);
        var ffOk = /ffmpeg version/i.test(ffOut);
        var analyzerFile = findAnalyzerScript(getSetting("analyzerPath", ""));

        var lines = [];
        lines.push("Python + NumPy + Pillow: " + (pyOk ? ("OK (" + pyOut + ")") : ("失败 -> " + pyOut)));
        lines.push("FFmpeg: " + (ffOk ? ("OK (" + ffOut + ")") : ("失败 -> " + ffOut)));
        lines.push("Analyzer 脚本: " + (analyzerFile ? ("OK (" + analyzerFile.fsName + ")") : "未找到 audio_waterfall_analyzer.py"));

        return {
            ok: pyOk && ffOk && !!analyzerFile,
            message: lines.join("\n")
        };
    }

    // ------------------------------------------------------------------------
    // After Effects Helpers (Match-Name Safe for Chinese & English AE)
    // ------------------------------------------------------------------------
    function ensureProjectFolder(name, parentFolder) {
        var root = parentFolder || app.project.rootFolder;
        for (var i = 1; i <= app.project.numItems; i++) {
            var item = app.project.item(i);
            if (item instanceof FolderItem && item.name === name && item.parentFolder === root) {
                return item;
            }
        }
        var f = app.project.items.addFolder(name);
        if (parentFolder) f.parentFolder = parentFolder;
        return f;
    }

    function makeUniqueCompName(baseName) {
        var candidate = baseName;
        var suffix = 2;
        while (true) {
            var exists = false;
            for (var i = 1; i <= app.project.numItems; i++) {
                if (app.project.item(i).name === candidate) {
                    exists = true;
                    break;
                }
            }
            if (!exists) return candidate;
            candidate = baseName + "_" + suffix;
            suffix++;
        }
    }

    function importOrReuseFootage(filePath, targetFolder) {
        var f = new File(filePath);
        if (!f.exists) throw new Error("找不到待导入的素材文件: " + filePath);
        var normTarget = f.fsName.toLowerCase();
        for (var i = 1; i <= app.project.numItems; i++) {
            var item = app.project.item(i);
            if (item instanceof FootageItem && item.mainSource && item.mainSource.file) {
                if (item.mainSource.file.fsName.toLowerCase() === normTarget) {
                    try { item.mainSource.reload(); } catch (e) {}
                    return item;
                }
            }
        }
        var io = new ImportOptions(f);
        if (io.canImportAs(ImportAsType.FOOTAGE)) {
            io.importAs = ImportAsType.FOOTAGE;
        }
        var imported = app.project.importFile(io);
        if (targetFolder) imported.parentFolder = targetFolder;
        return imported;
    }

    function addSlider(fx, name, defaultVal) {
        var eff = fx.addProperty("ADBE Slider Control");
        eff.name = name;
        eff.property(1).setValue(defaultVal);
        return eff;
    }

    function addCheckbox(fx, name, defaultBool) {
        var eff = fx.addProperty("ADBE Checkbox Control");
        eff.name = name;
        eff.property(1).setValue(defaultBool ? 1 : 0);
        return eff;
    }

    function addColor(fx, name, rgba) {
        var eff = fx.addProperty("ADBE Color Control");
        eff.name = name;
        eff.property(1).setValue(rgba);
        return eff;
    }

    function addDropdown(fx, name, items, defaultIdx1Based) {
        var eff = fx.addProperty("ADBE Dropdown Control");
        var idx = eff.propertyIndex;
        eff.name = name;
        var menuProp = eff.property(1).setPropertyParameters(items);
        // setPropertyParameters re-creates the effect; re-fetch and restore name
        var rebuilt = fx.property(idx);
        rebuilt.name = name;
        rebuilt.property(1).setValue(clampNum(defaultIdx1Based || 1, 1, items.length));
        return rebuilt;
    }

    function ensureJsExpressionEngine() {
        try {
            if (typeof ExpressionEngine !== "undefined" && app.project.expressionEngine !== ExpressionEngine.JAVASCRIPT_1_0) {
                app.project.expressionEngine = ExpressionEngine.JAVASCRIPT_1_0;
            }
        } catch (e) {}
    }

    function getActiveCompAudioFilePath() {
        var comp = app.project.activeItem;
        if (!(comp instanceof CompItem)) return null;
        // 1. Check selected layers first
        var layers = comp.selectedLayers;
        var i, lyr;
        for (i = 0; i < layers.length; i++) {
            lyr = layers[i];
            if (lyr instanceof AVLayer && lyr.hasAudio && lyr.source && lyr.source.file && lyr.source.file.exists) {
                return lyr.source.file.fsName;
            }
        }
        // 2. Fallback to any layer with audio & file source
        for (i = 1; i <= comp.numLayers; i++) {
            lyr = comp.layer(i);
            if (lyr instanceof AVLayer && lyr.hasAudio && lyr.source && lyr.source.file && lyr.source.file.exists) {
                return lyr.source.file.fsName;
            }
        }
        return null;
    }

    // ------------------------------------------------------------------------
    // Generator 1: 2D Spectrogram Heatmap Waterfall
    // ------------------------------------------------------------------------
    function build2DSpectrogramComp(meta, opts, assetFolder, specItem, audioItem) {
        var baseName = sanitizeFolderName(String(meta.sourceName || "Audio").replace(/\.[^\.]+$/, ""));
        var compName = makeUniqueCompName("AW_2D_" + baseName.slice(0, 24));
        var compW = opts.compWidth || 1920;
        var compH = opts.compHeight || 1080;
        var fps = opts.fps || meta.fps || 30;
        var duration = Math.max(1.0, Number(meta.duration) || 10.0);

        var comp = app.project.items.addComp(compName, compW, compH, 1.0, duration, fps);
        comp.bgColor = [0.01, 0.012, 0.025];

        // 1. Background Solid
        var bgLayer = comp.layers.addSolid([0.012, 0.015, 0.032], "AW_2D_BG", compW, compH, 1.0, duration);
        bgLayer.label = 8;

        // 2. Spectrogram Texture Layer (raw grayscale strip, processed in source space)
        var texLayer = comp.layers.add(specItem, duration);
        texLayer.name = "AW_2D_Spectrogram_Tex";
        texLayer.label = 10;

        // 3. PostFX Adjustment Layer (screen-space Scanlines + circular Glow)
        var fxLayer = comp.layers.addSolid([1, 1, 1], "AW_2D_PostFX", compW, compH, 1.0, duration);
        fxLayer.adjustmentLayer = true;
        fxLayer.label = 5;

        // 4. Optional Frequency Axis Grid & Live Playhead Bar
        var gridLayer = comp.layers.addShape();
        gridLayer.name = "AW_2D_GridOverlay";
        gridLayer.label = 9;

        // 5. Audio Track (optional)
        if (opts.importAudio && audioItem) {
            var audioLyr = comp.layers.add(audioItem, duration);
            audioLyr.name = "AW_Audio";
            audioLyr.moveToEnd();
            audioLyr.label = 7;
        }

        // 6. Control Null (top layer)
        var ctrl = comp.layers.addNull(duration);
        ctrl.name = "AW_Control";
        ctrl.label = 14;
        ctrl.moveToBeginning();
        ctrl.property("ADBE Transform Group").property("ADBE Position").setValue([compW * 0.5, compH * 0.5]);

        var cfx = ctrl.property("ADBE Effect Parade");
        addDropdown(cfx, "流动方向 / Direction", DIR_2D_ITEMS, opts.dir2D || 1);
        addDropdown(cfx, "配色预设 / Palette", PALETTE_ITEMS, opts.palette || 1);
        addSlider(cfx, "时间窗口(秒) / Time Window", opts.timeSpan2D || Math.max(opts.timeSpan || 5.0, 5.5));
        addSlider(cfx, "时间偏移(秒) / Time Offset", 0.0);
        addSlider(cfx, "振幅增益 / Gain", 0.95);
        addSlider(cfx, "底噪裁切 / Noise Floor", 0.10);
        addSlider(cfx, "对比曲线 / Gamma", 0.78);
        addSlider(cfx, "低频起点(%) / Freq Min %", 0.0);
        addSlider(cfx, "高频终点(%) / Freq Max %", 100.0);
        addSlider(cfx, "时间平滑 / Time Smooth", 0.35);
        addSlider(cfx, "频域柔化 / Freq Smooth", 0.45);
        addSlider(cfx, "扫描线网格 / Scanlines", 0.0);
        addCheckbox(cfx, "辉光开关 / Glow On", opts.enableGlow !== false);
        addSlider(cfx, "辉光强度 / Glow Intensity", 0.42);
        addSlider(cfx, "辉光半径 / Glow Radius", 22.0);
        addCheckbox(cfx, "标尺网格显示 / Show Grid", opts.showGrid !== false);
        addSlider(cfx, "背景透明度 / BG Opacity", 100.0);
        addColor(cfx, "自定义-底色 / Custom Shadow", [0.01, 0.015, 0.05, 1]);
        addColor(cfx, "自定义-暗部 / Custom Dark", [0.10, 0.12, 0.42, 1]);
        addColor(cfx, "自定义-中间 / Custom Mid", [0.22, 0.52, 0.92, 1]);
        addColor(cfx, "自定义-亮部 / Custom Bright", [0.55, 0.88, 1.00, 1]);
        addColor(cfx, "自定义-峰值 / Custom Highlight", [1.00, 0.99, 1.00, 1]);

        // --- Bind Background Opacity ---
        bgLayer.property("ADBE Transform Group").property("ADBE Opacity").expression =
            'clamp(thisComp.layer("AW_Control").effect("背景透明度 / BG Opacity")(1), 0, 100);';

        // --- Bind Spectrogram Texture Transform Expressions ---
        var specFps = Number(meta.specFps) || 50.0;
        var texTf = texLayer.property("ADBE Transform Group");

        texTf.property("ADBE Anchor Point").expression = [
            'var C = thisComp.layer("AW_Control");',
            'var f0 = clamp(C.effect("低频起点(%) / Freq Min %")(1), 0, 95) / 100;',
            'var f1 = clamp(C.effect("高频终点(%) / Freq Max %")(1), f0 * 100 + 2, 100) / 100;',
            'var fCenter = 0.5 * (f0 + f1);',
            'var tNow = time + C.effect("时间偏移(秒) / Time Offset")(1);',
            'var yImg = tNow * ' + specFps.toFixed(6) + ';',
            '[fCenter * width, yImg];'
        ].join("\n");

        texTf.property("ADBE Position").expression = [
            'var dir = Math.round(thisComp.layer("AW_Control").effect("流动方向 / Direction")(1));',
            'var cw = thisComp.width, ch = thisComp.height;',
            'if (dir === 1) [cw * 0.5, 0];',
            'else if (dir === 2) [cw * 0.5, ch];',
            'else if (dir === 3) [cw, ch * 0.5];',
            'else [0, ch * 0.5];'
        ].join("\n");

        texTf.property("ADBE Rotate Z").expression = [
            'var dir = Math.round(thisComp.layer("AW_Control").effect("流动方向 / Direction")(1));',
            '(dir === 3 || dir === 4) ? -90 : 0;'
        ].join("\n");

        texTf.property("ADBE Scale").expression = [
            'var C = thisComp.layer("AW_Control");',
            'var dir = Math.round(C.effect("流动方向 / Direction")(1));',
            'var f0 = clamp(C.effect("低频起点(%) / Freq Min %")(1), 0, 95) / 100;',
            'var f1 = clamp(C.effect("高频终点(%) / Freq Max %")(1), f0 * 100 + 2, 100) / 100;',
            'var fSpan = Math.max(0.02, f1 - f0);',
            'var winSec = Math.max(0.25, C.effect("时间窗口(秒) / Time Window")(1));',
            'var pxWindow = winSec * ' + specFps.toFixed(6) + ';',
            'var cw = thisComp.width, ch = thisComp.height;',
            'if (dir === 1) [(cw / (width * fSpan)) * 100, -(ch / pxWindow) * 100];',
            'else if (dir === 2) [(cw / (width * fSpan)) * 100, (ch / pxWindow) * 100];',
            'else if (dir === 3) [(ch / (width * fSpan)) * 100, (cw / pxWindow) * 100];',
            'else [(ch / (width * fSpan)) * 100, -(cw / pxWindow) * 100];'
        ].join("\n");

        // --- Screen-Space Processing & PostFX on Adjustment Layer (2MP viewport instead of 57MP source strip!) ---
        var pfx = fxLayer.property("ADBE Effect Parade");

        // 1) Frequency Smoothing (auto-rotates axis with Vertical vs Horizontal flow direction)
        var blurF = pfx.addProperty("ADBE Box Blur2");
        blurF.name = "AW_FreqSmooth";
        blurF.property("ADBE Box Blur2-0002").setValue(2);
        blurF.property("ADBE Box Blur2-0003").expression =
            'var d = Math.round(thisComp.layer("AW_Control").effect("流动方向 / Direction")(1)); (d===3||d===4) ? 3 : 2;';
        blurF.property("ADBE Box Blur2-0004").setValue(1);
        blurF.property("ADBE Box Blur2-0001").expression =
            'Math.max(0, thisComp.layer("AW_Control").effect("频域柔化 / Freq Smooth")(1));';

        // 2) Time Smoothing
        var blurT = pfx.addProperty("ADBE Box Blur2");
        blurT.name = "AW_TimeSmooth";
        blurT.property("ADBE Box Blur2-0002").setValue(2);
        blurT.property("ADBE Box Blur2-0003").expression =
            'var d = Math.round(thisComp.layer("AW_Control").effect("流动方向 / Direction")(1)); (d===3||d===4) ? 2 : 3;';
        blurT.property("ADBE Box Blur2-0004").setValue(1);
        blurT.property("ADBE Box Blur2-0001").expression =
            'Math.max(0, thisComp.layer("AW_Control").effect("时间平滑 / Time Smooth")(1));';

        // 3) Individual Levels (Gain / Noise Floor / Gamma)
        var lvl = pfx.addProperty("ADBE Pro Levels2");
        lvl.name = "AW_Levels";
        lvl.property("ADBE Pro Levels2-0004").expression =
            'clamp(thisComp.layer("AW_Control").effect("底噪裁切 / Noise Floor")(1), 0, 0.85);';
        lvl.property("ADBE Pro Levels2-0005").expression = [
            'var C = thisComp.layer("AW_Control");',
            'var floorV = clamp(C.effect("底噪裁切 / Noise Floor")(1), 0, 0.85);',
            'var g = Math.max(0.1, C.effect("振幅增益 / Gain")(1));',
            'clamp(1.0 / g, floorV + 0.05, 1.0);'
        ].join("\n");
        lvl.property("ADBE Pro Levels2-0006").expression =
            'clamp(thisComp.layer("AW_Control").effect("对比曲线 / Gamma")(1), 0.15, 4.0);';

        // 4) CC Toner (Pentone 5-Stop Scientific Colormap!)
        var toner = pfx.addProperty("CC Toner");
        toner.name = "AW_Palette";
        toner.property("CC Toner-0005").setValue(3); // 3 = Pentone

        function makeTonerStopExpr(stopIndex, customCtrlName) {
            return [
                'var C = thisComp.layer("AW_Control");',
                'var p = Math.round(C.effect("配色预设 / Palette")(1));',
                'if (p === 7) {',
                '  C.effect("' + customCtrlName + '")(1);',
                '} else {',
                PALETTE_PICKER_EXPR,
                '  pickPalette(p)[' + stopIndex + '];',
                '}'
            ].join("\n");
        }
        toner.property("CC Toner-0003").expression = makeTonerStopExpr(0, "自定义-底色 / Custom Shadow");
        toner.property("CC Toner-0007").expression = makeTonerStopExpr(1, "自定义-暗部 / Custom Dark");
        toner.property("CC Toner-0002").expression = makeTonerStopExpr(2, "自定义-中间 / Custom Mid");
        toner.property("CC Toner-0006").expression = makeTonerStopExpr(3, "自定义-亮部 / Custom Bright");
        toner.property("CC Toner-0001").expression = makeTonerStopExpr(4, "自定义-峰值 / Custom Highlight");

        // 5) Scanlines + Glow
        var blinds = pfx.addProperty("ADBE Venetian Blinds");
        blinds.name = "AW_Scanlines";
        blinds.property("ADBE Venetian Blinds-0003").setValue(6); // Width 6px
        blinds.property("ADBE Venetian Blinds-0004").setValue(1);
        blinds.property("ADBE Venetian Blinds-0002").expression =
            'var d = Math.round(thisComp.layer("AW_Control").effect("流动方向 / Direction")(1)); (d===3||d===4) ? 0 : 90;';
        blinds.property("ADBE Venetian Blinds-0001").expression =
            'clamp(thisComp.layer("AW_Control").effect("扫描线网格 / Scanlines")(1), 0, 50);';

        var glow = pfx.addProperty("ADBE Glo2");
        glow.name = "AW_Glow";
        glow.property("ADBE Glo2-0002").setValue(68); // High threshold so only hot harmonic peaks glow cleanly!
        glow.property("ADBE Glo2-0003").expression =
            'Math.max(0, thisComp.layer("AW_Control").effect("辉光半径 / Glow Radius")(1));';
        glow.property("ADBE Glo2-0004").expression = [
            'var C = thisComp.layer("AW_Control");',
            '(C.effect("辉光开关 / Glow On")(1) >= 0.5) ? Math.max(0, C.effect("辉光强度 / Glow Intensity")(1)) : 0;'
        ].join("\n");

        // --- Frequency Grid & Live Edge Overlay ---
        build2DGridOverlay(comp, gridLayer, meta);

        return comp;
    }

    function build2DGridOverlay(comp, gridLayer, meta) {
        var cw = comp.width;
        var ch = comp.height;
        var ticks = meta.freqTicks || [];
        var contents = gridLayer.property("ADBE Root Vectors Group");

        // Opacity controlled by Show Grid checkbox
        gridLayer.property("ADBE Transform Group").property("ADBE Opacity").expression =
            '(thisComp.layer("AW_Control").effect("标尺网格显示 / Show Grid")(1) >= 0.5) ? 55 : 0;';

        // 1) Thin subtle frequency grid lines (auto-reacts to Vertical vs Horizontal + Freq crop!)
        var ticksLiteral = jsonStringify(ticks);
        for (var i = 0; i < ticks.length; i++) {
            var normPos = ticks[i].norm;
            var grp = contents.addProperty("ADBE Vector Group");
            grp.name = "Tick_" + ticks[i].label;
            var sub = grp.property("ADBE Vectors Group");
            var pathProp = sub.addProperty("ADBE Vector Shape - Group").property("ADBE Vector Shape");
            pathProp.expression = [
                'var C = thisComp.layer("AW_Control");',
                'var dir = Math.round(C.effect("流动方向 / Direction")(1));',
                'var f0 = clamp(C.effect("低频起点(%) / Freq Min %")(1), 0, 95) / 100;',
                'var f1 = clamp(C.effect("高频终点(%) / Freq Max %")(1), f0 * 100 + 2, 100) / 100;',
                'var u = (' + normPos.toFixed(5) + ' - f0) / Math.max(0.02, f1 - f0);',
                'var cw = thisComp.width, ch = thisComp.height;',
                'if (u < 0.01 || u > 0.99) {',
                '  createPath([[0,0],[0,0]], [], [], false);',
                '} else if (dir === 1 || dir === 2) {',
                '  var x = (u - 0.5) * cw;',
                '  createPath([[x, -ch*0.5], [x, ch*0.5]], [], [], false);',
                '} else {',
                '  var y = (0.5 - u) * ch;',
                '  createPath([[-cw*0.5, y], [cw*0.5, y]], [], [], false);',
                '}'
            ].join("\n");
            var st = sub.addProperty("ADBE Vector Graphic - Stroke");
            st.property("ADBE Vector Stroke Color").setValue([0.75, 0.88, 1.0, 1]);
            st.property("ADBE Vector Stroke Width").setValue(1.0);
            st.property("ADBE Vector Stroke Opacity").setValue(24);
        }

        // 2) Subtle dark HUD backdrop bar behind frequency tick labels so labels stay legible over bright choruses
        var hudBar = comp.layers.addSolid([0.01, 0.015, 0.03], "AW_2D_LabelBar", cw, ch, 1.0, comp.duration);
        hudBar.label = 9;
        hudBar.moveAfter(gridLayer);
        var hudTf = hudBar.property("ADBE Transform Group");
        hudTf.property("ADBE Position").expression = [
            'var dir = Math.round(thisComp.layer("AW_Control").effect("流动方向 / Direction")(1));',
            'var cw = thisComp.width, ch = thisComp.height;',
            'if (dir === 1) [cw * 0.5, ch - 20];',
            'else if (dir === 2) [cw * 0.5, 20];',
            'else if (dir === 3) [48, ch * 0.5];',
            'else [cw - 48, ch * 0.5];'
        ].join("\n");
        hudTf.property("ADBE Scale").expression = [
            'var dir = Math.round(thisComp.layer("AW_Control").effect("流动方向 / Direction")(1));',
            'var cw = thisComp.width, ch = thisComp.height;',
            '(dir === 1 || dir === 2) ? [100, (40 / ch) * 100] : [(96 / cw) * 100, 100];'
        ].join("\n");
        hudTf.property("ADBE Opacity").expression =
            '(thisComp.layer("AW_Control").effect("标尺网格显示 / Show Grid")(1) >= 0.5) ? 58 : 0;';

        // 3) Subtle text labels for frequency ticks
        for (var j = 0; j < ticks.length; j++) {
            var tk = ticks[j];
            var txtLyr = comp.layers.addText(tk.label);
            txtLyr.name = "AW_Label_" + tk.label;
            txtLyr.label = 9;
            txtLyr.moveBefore(hudBar);
            var td = txtLyr.property("ADBE Text Properties").property("ADBE Text Document").value;
            td.fontSize = Math.max(15, Math.round(ch * 0.017));
            td.fillColor = [0.92, 0.96, 1.0];
            td.justification = ParagraphJustification.CENTER_JUSTIFY;
            txtLyr.property("ADBE Text Properties").property("ADBE Text Document").setValue(td);

            txtLyr.property("ADBE Transform Group").property("ADBE Position").expression = [
                'var C = thisComp.layer("AW_Control");',
                'var dir = Math.round(C.effect("流动方向 / Direction")(1));',
                'var f0 = clamp(C.effect("低频起点(%) / Freq Min %")(1), 0, 95) / 100;',
                'var f1 = clamp(C.effect("高频终点(%) / Freq Max %")(1), f0 * 100 + 2, 100) / 100;',
                'var u = (' + tk.norm.toFixed(5) + ' - f0) / Math.max(0.02, f1 - f0);',
                'var cw = thisComp.width, ch = thisComp.height;',
                'if (dir === 1) [u * cw, ch - 14];',
                'else if (dir === 2) [u * cw, 26];',
                'else if (dir === 3) [48, (1 - u) * ch + 6];',
                'else [cw - 48, (1 - u) * ch + 6];'
            ].join("\n");

            txtLyr.property("ADBE Transform Group").property("ADBE Opacity").expression = [
                'var C = thisComp.layer("AW_Control");',
                'if (C.effect("标尺网格显示 / Show Grid")(1) < 0.5) { 0; } else {',
                '  var f0 = clamp(C.effect("低频起点(%) / Freq Min %")(1), 0, 95) / 100;',
                '  var f1 = clamp(C.effect("高频终点(%) / Freq Max %")(1), f0 * 100 + 2, 100) / 100;',
                '  var u = (' + tk.norm.toFixed(5) + ' - f0) / Math.max(0.02, f1 - f0);',
                '  (u >= 0.03 && u <= 0.97) ? 88 : 0;',
                '}'
            ].join("\n");
        }
        return ticksLiteral;
    }

    // ------------------------------------------------------------------------
    // Generator 2: 3D / 2.5D Stacked Ridge Waterfall — Dual Engine Architecture
    //   Engine 1: GPU Engine (1600x2 DispRow + GPU ADBE Displacement Map, 0 JSON!)
    //   Engine 2: Vector Bezier Engine (Chunked ~48KB JSON + Tight Canvas + Baked RMS)
    // Shared Optimizations:
    //   - Baked Live RMS keyframes via setValuesAtTimes (0 JSON reads on outer ridges!)
    //   - Exact integer-cycle + frame-grid quantized Time Remapping (~97% cache reuse!)
    //   - Tight precomp bounds (1600x520 / 2048x600) + outer Scale X Width control
    //   - Lazy single-palette Tint evaluation
    // ------------------------------------------------------------------------
    function build3DRidgeSrcGPU(preCompName, compName, baseName, meta, assetFolder, specItem, preW, preH, baseLineY, baseWaveW, duration, fps) {
        var mainCompRef = 'comp("' + compName.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '")';
        var specFps = Number(meta.specFps) || 60.0;
        var maxAmp = Math.max(100, baseLineY - 24);
        var baseLineOffset = baseLineY - preH * 0.5;
        var overscanHalfW = preW * 0.5 + 32; // Extend past left/right comp edges so Minimax never draws side walls!

        // Micro 1D Heightmap Precomp (preW x 4 px -> AE min height is 4, only ~6,400 pixels on GPU!)
        var dispCompName = makeUniqueCompName("AW_3D_DispRow_" + baseName.slice(0, 16));
        var dispComp = app.project.items.addComp(dispCompName, preW, 4, 1.0, duration, fps);
        dispComp.parentFolder = assetFolder;
        dispComp.bgColor = [0, 0, 0];

        // Helper to add a ZERO-effect raw GPU crop slice of spectrogram_raw.png
        // (CRITICAL: never apply effects directly on the 2048x18000 source strip, or AE blurs 36M pixels!)
        function addSpecSliceLayer(name, rowOffsetSign, isMain) {
            var sl = dispComp.layers.add(specItem, duration);
            sl.name = name;
            var tf = sl.property("ADBE Transform Group");
            var yExpr = (rowOffsetSign === 0)
                ? ('var yRow = clamp(time * ' + specFps.toFixed(6) + ', 0, Math.max(0, height - 1));')
                : ('var ts = Math.max(0, C.effect("时间平滑 / Time Smooth")(1));\n'
                    + 'var yRow = clamp(time * ' + specFps.toFixed(6) + ' + (' + rowOffsetSign + ') * ts * 1.6, 0, Math.max(0, height - 1));');
            tf.property("ADBE Anchor Point").expression = [
                'var C = ' + mainCompRef + '.layer("AW_Control");',
                'var f0 = clamp(C.effect("低频起点(%) / Freq Min %")(1), 0, 92) / 100;',
                'var f1 = clamp(C.effect("高频终点(%) / Freq Max %")(1), f0 * 100 + 4, 100) / 100;',
                'var fCenter = 0.5 * (f0 + f1);',
                yExpr,
                '[fCenter * width, yRow];'
            ].join("\n");
            tf.property("ADBE Position").setValue([preW * 0.5, 2]);
            tf.property("ADBE Scale").expression = [
                'var C = ' + mainCompRef + '.layer("AW_Control");',
                'var f0 = clamp(C.effect("低频起点(%) / Freq Min %")(1), 0, 92) / 100;',
                'var f1 = clamp(C.effect("高频终点(%) / Freq Max %")(1), f0 * 100 + 4, 100) / 100;',
                'var fSpan = Math.max(0.04, f1 - f0);',
                '[(' + preW + ' / (width * fSpan)) * 100, 800];'
            ].join("\n");
            if (isMain) {
                tf.property("ADBE Opacity").expression =
                    '(time > 0.0001 && time <= ' + duration.toFixed(4) + ') ? 100 : 0;';
            } else {
                tf.property("ADBE Opacity").expression = [
                    'if (time <= 0.0001 || time > ' + duration.toFixed(4) + ') { 0; } else {',
                    '  var ts = Math.max(0, ' + mainCompRef + '.layer("AW_Control").effect("时间平滑 / Time Smooth")(1));',
                    '  (ts <= 0.05) ? 0 : clamp(ts * 20.0, 0, 33);',
                    '}'
                ].join("\n");
            }
            return sl;
        }

        // Guaranteed 100% opaque black base layer in DispRow so x=0 / x=preW-1 NEVER have alpha<1
        // (ADBE Displacement Map treats transparent pixels as neutral 0.5 = upward edge spike!)
        var dispBg = dispComp.layers.addSolid([0, 0, 0], "AW_DispBlackBG", preW, 4, 1.0, duration);
        dispBg.moveToEnd();

        // Bottom: 3-tap GPU temporal smoothing via pure texture crops (0 source-space effects!)
        addSpecSliceLayer("AW_SpecRow_Main", 0, true);
        addSpecSliceLayer("AW_SpecRow_Prev", -1, false);
        addSpecSliceLayer("AW_SpecRow_Next", 1, false);

        // Middle: 1600x4 Adjustment Layer (processes ONLY 6,400 pixels instead of 36,600,000 pixels!)
        var dispFxLyr = dispComp.layers.addSolid([1, 1, 1], "AW_DispFX", preW, 4, 1.0, duration);
        dispFxLyr.adjustmentLayer = true;
        var sfx = dispFxLyr.property("ADBE Effect Parade");

        // Frequency Smooth + Curve Smooth (3-iter near-Gaussian horizontal blur on 6,400 pixels!)
        var blurF = sfx.addProperty("ADBE Box Blur2");
        blurF.name = "AW_FreqSmooth";
        blurF.property("ADBE Box Blur2-0002").setValue(3);
        blurF.property("ADBE Box Blur2-0003").setValue(2); // Horizontal
        blurF.property("ADBE Box Blur2-0004").setValue(1);
        blurF.property("ADBE Box Blur2-0001").expression = [
            'var C = ' + mainCompRef + '.layer("AW_Control");',
            'var fs = Math.max(0, C.effect("频域平滑 / Freq Smooth")(1));',
            'var cs = clamp(C.effect("曲线平滑度 / Curve Smooth")(1), 0, 100) / 100;',
            'fs * 6.5 + cs * 12.0;'
        ].join("\n");

        // Noise Gate + Power Curve (Individual Levels -> full [0..1] 256-level displacement range!)
        var lvl = sfx.addProperty("ADBE Pro Levels2");
        lvl.name = "AW_GateCurve";
        lvl.property("ADBE Pro Levels2-0004").expression =
            'clamp(' + mainCompRef + '.layer("AW_Control").effect("底噪门限 / Noise Gate")(1), 0, 0.75);';
        lvl.property("ADBE Pro Levels2-0005").setValue(1.0);
        lvl.property("ADBE Pro Levels2-0006").expression = [
            'var pwr = clamp(' + mainCompRef + '.layer("AW_Control").effect("振幅曲线 / Power Curve")(1), 0.3, 4.0);',
            'clamp(1.0 / pwr, 0.2, 3.5);'
        ].join("\n");

        // Top: GPU Radial Edge Taper Matte (Multiply, 6,400 pixels!) -> silky Joy Division silhouette!
        var taperLyr = dispComp.layers.addSolid([1, 1, 1], "AW_EdgeTaper", preW, 4, 1.0, duration);
        taperLyr.blendingMode = BlendingMode.MULTIPLY;
        var tRamp = taperLyr.property("ADBE Effect Parade").addProperty("ADBE Ramp");
        tRamp.name = "AW_TaperRamp";
        tRamp.property("ADBE Ramp-0001").setValue([preW * 0.5, 2]);
        tRamp.property("ADBE Ramp-0002").setValue([1, 1, 1, 1]);
        tRamp.property("ADBE Ramp-0003").setValue([0, 2]);
        tRamp.property("ADBE Ramp-0004").setValue([0, 0, 0, 1]);
        tRamp.property("ADBE Ramp-0005").setValue(2); // Radial
        var tLvl = taperLyr.property("ADBE Effect Parade").addProperty("ADBE Pro Levels2");
        tLvl.name = "AW_TaperShape";
        tLvl.property("ADBE Pro Levels2-0006").expression = [
            'var tp = clamp(' + mainCompRef + '.layer("AW_Control").effect("边缘收束 / Edge Taper")(1), 0, 100);',
            'linear(tp, 0, 100, 10.0, 0.85);'
        ].join("\n");
        taperLyr.property("ADBE Transform Group").property("ADBE Opacity").expression = [
            'var tp = clamp(' + mainCompRef + '.layer("AW_Control").effect("边缘收束 / Edge Taper")(1), 0, 100);',
            '(tp <= 0.1) ? 0 : clamp(tp * 4.0, 0, 100);'
        ].join("\n");

        // Main Single-Ridge Precomp (preW x preH):
        // Gap-free Isotropic Silhouette Stroke:
        //   Layer 4 (Hidden): AW_DispMap (1600x4 GPU heightmap)
        //   Layer 3: Pure White Displaced Silhouette + ADBE Minimax (uniform perpendicular thickness on 90deg cliffs!)
        //   Layer 2: Pure Black Displaced Core (cleanly carves interior -> uniform stroke + solid occlusion!)
        //   Layer 1: Adjustment Layer with ADBE Extract (keys out black core cleanly when Occlusion Fill is OFF!)
        var preComp = app.project.items.addComp(preCompName, preW, preH, 1.0, duration, fps);
        preComp.parentFolder = assetFolder;
        preComp.bgColor = [0, 0, 0];

        var dispLayer = preComp.layers.add(dispComp, duration);
        dispLayer.name = "AW_DispMap";
        dispLayer.enabled = false;
        dispLayer.property("ADBE Transform Group").property("ADBE Position").setValue([preW * 0.5, preH * 0.5]);

        var yPosExpr = [
            'var amp = clamp(' + mainCompRef + '.layer("AW_Control").effect("波峰高度 / Amplitude")(1), 0, ' + maxAmp + ');',
            '[0, ' + baseLineOffset.toFixed(2) + ' - amp * 0.5];'
        ].join("\n");

        var maxVertExpr = [
            'var amp = clamp(' + mainCompRef + '.layer("AW_Control").effect("波峰高度 / Amplitude")(1), 0, ' + maxAmp + ');',
            'amp * 0.5;'
        ].join("\n");

        function addDisplacedSilhouette(layerName, fillRgba) {
            var lyr = preComp.layers.addShape();
            lyr.name = layerName;
            lyr.property("ADBE Transform Group").property("ADBE Position").setValue([preW * 0.5, preH * 0.5]);

            var grp = lyr.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
            grp.name = "AW_SilGrp";
            grp.property("ADBE Vector Transform Group").property("ADBE Vector Position").expression = yPosExpr;

            var vecs = grp.property("ADBE Vectors Group");
            var pathProp = vecs.addProperty("ADBE Vector Shape - Group").property("ADBE Vector Shape");
            var sh = new Shape();
            sh.vertices = [
                [-overscanHalfW, 0],
                [overscanHalfW, 0],
                [overscanHalfW, preH + 360],
                [-overscanHalfW, preH + 360]
            ];
            sh.closed = true;
            pathProp.setValue(sh);

            var fl = vecs.addProperty("ADBE Vector Graphic - Fill");
            fl.property("ADBE Vector Fill Color").setValue(fillRgba);

            var de = lyr.property("ADBE Effect Parade").addProperty("ADBE Displacement Map");
            de.name = "AW_GPU_Displace";
            de.property("ADBE Displacement Map-0001").setValue(dispLayer.index);
            de.property("ADBE Displacement Map-0002").setValue(11); // Horizontal Off
            de.property("ADBE Displacement Map-0003").setValue(0);
            de.property("ADBE Displacement Map-0004").setValue(5);  // Vertical Luminance
            de.property("ADBE Displacement Map-0005").expression = maxVertExpr;
            de.property("ADBE Displacement Map-0006").setValue(2);  // Stretch Map to Fit
            de.property("ADBE Displacement Map-0007").setValue(0);  // Wrap Off
            de.property("ADBE Displacement Map-0008").setValue(0);  // Expand Off
            return lyr;
        }

        // Layer 3: Pure White Halo dilated circularly via Gaussian Alpha-Threshold (100% uniform, 100% bright, 0 gaps!)
        var haloLyr = addDisplacedSilhouette("AW_GPU_StrokeHalo", [1, 1, 1, 1]);
        var hfx = haloLyr.property("ADBE Effect Parade");
        var haloBlur = hfx.addProperty("ADBE Box Blur2");
        haloBlur.name = "AW_StrokeExpand";
        haloBlur.property("ADBE Box Blur2-0002").setValue(3); // 3 iterations = smooth circular Gaussian dilation
        haloBlur.property("ADBE Box Blur2-0003").setValue(1); // Horizontal and Vertical
        haloBlur.property("ADBE Box Blur2-0004").setValue(1); // Repeat Edge Pixels -> clean flat ends!
        haloBlur.property("ADBE Box Blur2-0001").expression =
            'Math.max(1.0, ' + mainCompRef + '.layer("AW_Control").effect("线条粗细 / Stroke Width")(1) * 1.25);';

        var haloAlpha = hfx.addProperty("ADBE Pro Levels2");
        haloAlpha.name = "AW_StrokeCrisp";
        haloAlpha.property("ADBE Pro Levels2-0032").setValue(0.06); // Alpha Input Black
        haloAlpha.property("ADBE Pro Levels2-0033").setValue(0.32); // Alpha Input White -> solid crisp AA edge!

        var haloFill = hfx.addProperty("ADBE Fill");
        haloFill.name = "AW_PureWhite";
        haloFill.property("ADBE Fill-0002").setValue([1, 1, 1, 1]); // Guarantees 100% pure luminous white RGB!

        // Layer 2: Pure Black Core (carves exact interior cleanly -> crisp uniform white ridge line + solid occlusion!)
        var coreLyr = addDisplacedSilhouette("AW_GPU_BlackCore", [0, 0, 0, 1]);

        // Layer 1: Adjustment Layer with ADBE Extract -> live Occlusion Fill On/Off toggle!
        var alphaAdj = preComp.layers.addSolid([1, 1, 1], "AW_GPU_OcclusionKey", preW, preH, 1.0, duration);
        alphaAdj.adjustmentLayer = true;
        var ext = alphaAdj.property("ADBE Effect Parade").addProperty("ADBE Extract");
        ext.name = "AW_OcclusionExtract";
        ext.property("ADBE Extract-0002").setValue(1); // Luminance
        ext.property("ADBE Extract-0003").expression = [
            'var C = ' + mainCompRef + '.layer("AW_Control");',
            'var on = (C.effect("遮挡填充开关 / Occlusion Fill")(1) >= 0.5);',
            'var op = clamp(C.effect("填充不透明度 / Fill Opacity")(1), 0, 100);',
            '(!on || op <= 1) ? 16 : 0;'
        ].join("\n");
        ext.property("ADBE Extract-0005").expression = [
            'var C = ' + mainCompRef + '.layer("AW_Control");',
            'var on = (C.effect("遮挡填充开关 / Occlusion Fill")(1) >= 0.5);',
            'var op = clamp(C.effect("填充不透明度 / Fill Opacity")(1), 0, 100);',
            '(!on || op <= 1) ? 14 : 0;'
        ].join("\n");

        // Ensure Displacement Map layer index stays pinned to bottom AW_DispMap after adding upper layers!
        dispLayer.moveToEnd();
        haloLyr.property("ADBE Effect Parade").property("AW_GPU_Displace").property("ADBE Displacement Map-0001").setValue(dispLayer.index);
        coreLyr.property("ADBE Effect Parade").property("AW_GPU_Displace").property("ADBE Displacement Map-0001").setValue(dispLayer.index);

        return preComp;
    }

    function build3DRidgeSrcVector(preCompName, compName, meta, assetFolder, vecSourceInfo, preW, preH, baseLineY, baseWaveW, duration, fps) {
        var mainCompRef = 'comp("' + compName.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '")';
        var maxAmp = Math.max(100, baseLineY - 20);
        var preComp = app.project.items.addComp(preCompName, preW, preH, 1.0, duration, fps);
        preComp.parentFolder = assetFolder;
        preComp.bgColor = [0, 0, 0];

        var masterShape = preComp.layers.addShape();
        masterShape.name = "AW_MasterRidge";
        masterShape.property("ADBE Transform Group").property("ADBE Position").setValue([preW * 0.5, baseLineY]);

        var rootVec = masterShape.property("ADBE Root Vectors Group");

        var strokeGrp = rootVec.addProperty("ADBE Vector Group");
        strokeGrp.name = "AW_StrokeGrp";
        var strokeVecs = strokeGrp.property("ADBE Vectors Group");
        var strokePathShape = strokeVecs.addProperty("ADBE Vector Shape - Group");
        strokePathShape.name = "AW_StrokePath";

        var dataReaderSnippet;
        if (vecSourceInfo.chunked) {
            // Ultra-fast chunked reader: each frame marshals ONLY 1 tiny ~48KB 10-second chunk!
            dataReaderSnippet = [
                'var chunkPrefix = "' + vecSourceInfo.chunkPrefix.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '";',
                'var chunkFrames = ' + vecSourceInfo.framesPerChunk + ';',
                'var numChunks = ' + vecSourceInfo.numChunks + ';',
                'var nFrames = ' + vecSourceInfo.totalFrames + ';',
                'var nBins = ' + vecSourceInfo.bins + ';',
                'var dataFps = ' + Number(vecSourceInfo.jsonFps).toFixed(4) + ';',
                'var durMax = ' + Number(meta.duration).toFixed(4) + ';',
                'var chunkCache = {};',
                'function readSample(fIdx, b) {',
                '  var ci = clamp(Math.floor(fIdx / chunkFrames), 0, numChunks - 1);',
                '  var ch = chunkCache[ci];',
                '  if (!ch) {',
                '    var tag = (ci < 10 ? "00" : (ci < 100 ? "0" : "")) + ci;',
                '    ch = footage(chunkPrefix + tag + ".json").sourceData;',
                '    chunkCache[ci] = ch;',
                '  }',
                '  var lf = clamp(fIdx - ch.startFrame, 0, ch.frames - 1);',
                '  return (ch.data.charCodeAt(lf * nBins + b) - ch.encBase) / ch.encMax;',
                '}'
            ].join("\n");
        } else {
            // Graceful fallback for legacy monolithic waterfall_data.json
            dataReaderSnippet = [
                'var d = footage("' + vecSourceInfo.legacyName.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '").sourceData;',
                'var nFrames = d.frames;',
                'var nBins = d.bins;',
                'var dataFps = d.fps;',
                'var durMax = d.duration;',
                'function readSample(fIdx, b) {',
                '  return (d.data.charCodeAt(fIdx * nBins + b) - d.encBase) / d.encMax;',
                '}'
            ].join("\n");
        }

        strokePathShape.property("ADBE Vector Shape").expression = [
            'var C = ' + mainCompRef + '.layer("AW_Control");',
            dataReaderSnippet,
            'var W = ' + baseWaveW + ';',
            'var amp = clamp(C.effect("波峰高度 / Amplitude")(1), 0, ' + maxAmp + ');',
            'var pwr = clamp(C.effect("振幅曲线 / Power Curve")(1), 0.3, 4.0);',
            'var gate = clamp(C.effect("底噪门限 / Noise Gate")(1), 0, 0.7);',
            'var f0Pct = clamp(C.effect("低频起点(%) / Freq Min %")(1), 0, 92) / 100;',
            'var f1Pct = clamp(C.effect("高频终点(%) / Freq Max %")(1), f0Pct * 100 + 4, 100) / 100;',
            'var fSmooth = Math.round(clamp(C.effect("频域平滑 / Freq Smooth")(1), 0, 4));',
            'var tSmooth = Math.round(clamp(C.effect("时间平滑 / Time Smooth")(1), 0, 4));',
            'var taper = clamp(C.effect("边缘收束 / Edge Taper")(1), 0, 100) / 100;',
            'var tension = (clamp(C.effect("曲线平滑度 / Curve Smooth")(1), 0, 100) / 100) * 0.36;',
            'var bStart = Math.floor(f0Pct * (nBins - 1));',
            'var bEnd = Math.ceil(f1Pct * (nBins - 1));',
            'if (bEnd <= bStart + 2) bEnd = Math.min(nBins - 1, bStart + 3);',
            'var count = bEnd - bStart + 1;',
            'var raw = [];',
            'var tSample = time;',
            'var fiFloat = tSample * dataFps;',
            'var validTime = (tSample > 0.0001 && tSample <= durMax + 0.05);',
            'var i, j, b, sum, wSum, wt, fOff, fIdx, f0, f1, fr, v0, v1, v;',
            'if (!validTime || nFrames <= 0) {',
            '  for (i = 0; i < count; i++) raw.push(0);',
            '} else {',
            '  for (i = 0; i < count; i++) {',
            '    b = bStart + i;',
            '    sum = 0; wSum = 0;',
            '    for (fOff = -tSmooth; fOff <= tSmooth; fOff++) {',
            '      wt = (tSmooth === 0) ? 1 : (1 - Math.abs(fOff) / (tSmooth + 1));',
            '      fIdx = clamp(fiFloat + fOff, 0, nFrames - 1);',
            '      f0 = Math.floor(fIdx);',
            '      f1 = Math.min(nFrames - 1, f0 + 1);',
            '      fr = fIdx - f0;',
            '      v0 = readSample(f0, b);',
            '      v1 = readSample(f1, b);',
            '      sum += (v0 + (v1 - v0) * fr) * wt;',
            '      wSum += wt;',
            '    }',
            '    raw.push(sum / wSum);',
            '  }',
            '}',
            'var vals = [];',
            'for (i = 0; i < count; i++) {',
            '  if (fSmooth > 0) {',
            '    sum = 0; wSum = 0;',
            '    for (j = -fSmooth; j <= fSmooth; j++) {',
            '      var bi = clamp(i + j, 0, count - 1);',
            '      wt = 1 - Math.abs(j) / (fSmooth + 1);',
            '      sum += raw[bi] * wt;',
            '      wSum += wt;',
            '    }',
            '    v = sum / wSum;',
            '  } else {',
            '    v = raw[i];',
            '  }',
            '  v = (v <= gate) ? 0 : (v - gate) / Math.max(0.05, 1.0 - gate);',
            '  v = Math.pow(clamp(v, 0, 1), pwr);',
            '  if (taper > 0.001) {',
            '    var uEdge = i / Math.max(1, count - 1);',
            '    var win = 0.5 - 0.5 * Math.cos(Math.PI * 2 * uEdge);',
            '    var env = (1 - taper) + taper * Math.pow(win, 0.55);',
            '    v *= env;',
            '  }',
            '  vals.push(v);',
            '}',
            'var pts = [], inT = [], outT = [];',
            'var stepX = W / Math.max(1, count - 1);',
            'for (i = 0; i < count; i++) {',
            '  pts.push([-W * 0.5 + i * stepX, -vals[i] * amp]);',
            '}',
            'if (tension > 0.001 && count >= 3) {',
            '  var tx = stepX * tension;',
            '  for (i = 0; i < count; i++) {',
            '    var yPrev = (i > 0) ? pts[i - 1][1] : pts[i][1];',
            '    var yNext = (i < count - 1) ? pts[i + 1][1] : pts[i][1];',
            '    var dy = (yNext - yPrev) * 0.5 * tension;',
            '    inT.push([-tx, -dy]);',
            '    outT.push([tx, dy]);',
            '  }',
            '  createPath(pts, inT, outT, false);',
            '} else {',
            '  createPath(pts, [], [], false);',
            '}'
        ].join("\n");

        var strokeEff = strokeVecs.addProperty("ADBE Vector Graphic - Stroke");
        strokeEff.name = "AW_Stroke";
        strokeEff.property("ADBE Vector Stroke Line Cap").setValue(2);
        strokeEff.property("ADBE Vector Stroke Line Join").setValue(2);
        strokeEff.property("ADBE Vector Stroke Color").setValue([1, 1, 1, 1]);
        strokeEff.property("ADBE Vector Stroke Width").expression =
            'Math.max(0.5, ' + mainCompRef + '.layer("AW_Control").effect("线条粗细 / Stroke Width")(1));';

        var fillGrp = rootVec.addProperty("ADBE Vector Group");
        fillGrp.name = "AW_OcclusionGrp";
        var fillVecs = fillGrp.property("ADBE Vectors Group");
        var fillPathShape = fillVecs.addProperty("ADBE Vector Shape - Group");
        fillPathShape.name = "AW_OcclusionPath";

        fillPathShape.property("ADBE Vector Shape").expression = [
            'var sp = content("AW_StrokeGrp").content("AW_StrokePath").path;',
            'var pts = sp.points();',
            'var inT = sp.inTangents();',
            'var outT = sp.outTangents();',
            'var n = pts.length;',
            'if (n >= 2) {',
            '  var baseY = 44;',
            '  pts.push([pts[n - 1][0], baseY], [pts[0][0], baseY]);',
            '  if (inT.length === n && outT.length === n) {',
            '    inT.push([0, 0], [0, 0]);',
            '    outT.push([0, 0], [0, 0]);',
            '    createPath(pts, inT, outT, true);',
            '  } else {',
            '    createPath(pts, [], [], true);',
            '  }',
            '} else {',
            '  sp;',
            '}'
        ].join("\n");

        var fillEff = fillVecs.addProperty("ADBE Vector Graphic - Fill");
        fillEff.name = "AW_Fill";
        fillEff.property("ADBE Vector Fill Color").setValue([0, 0, 0, 1]);
        fillEff.property("ADBE Vector Fill Opacity").expression = [
            'var C = ' + mainCompRef + '.layer("AW_Control");',
            '(C.effect("遮挡填充开关 / Occlusion Fill")(1) >= 0.5) ? clamp(C.effect("填充不透明度 / Fill Opacity")(1), 0, 100) : 0;'
        ].join("\n");

        return preComp;
    }

    function build3DRidgeComp(meta, opts, assetFolder, specItem, vecSourceInfo, audioItem) {
        var useGPU = (opts.engine3D !== 2);
        var baseName = sanitizeFolderName(String(meta.sourceName || "Audio").replace(/\.[^\.]+$/, ""));
        var tagEngine = useGPU ? "GPU_" : "Vec_";
        var compName = makeUniqueCompName("AW_3D_" + tagEngine + baseName.slice(0, 20));
        var preCompName = makeUniqueCompName("AW_3D_RidgeSrc_" + tagEngine + baseName.slice(0, 14));
        var compW = opts.compWidth || 1920;
        var compH = opts.compHeight || 1080;
        var fps = opts.fps || meta.fps || 30;
        var duration = Math.max(1.0, Number(meta.duration) || 10.0);
        var ridgeCount = clampNum(Math.round(opts.ridgeCount || 36), 8, 90);

        // Tight precomp canvas: 1600x520 (FHD) / 2048x600 (2K/4K) -> -56% pixel fill & Tint overhead!
        var preW = (compW >= 2560) ? 2048 : 1600;
        var preH = (compW >= 2560) ? 600 : 520;
        var baseLineY = preH - 44;
        var baseWaveW = useGPU ? preW : Math.round(preW * 0.92);

        var isJoyDiv = (opts.palette === 6);
        var defaultColorMode = isJoyDiv ? 4 : 1;

        // --------------------------------------------------------------------
        // Step A: Create Main 3D Comp + Control Null FIRST (so precomp expressions resolve!)
        // --------------------------------------------------------------------
        var comp = app.project.items.addComp(compName, compW, compH, 1.0, duration, fps);
        comp.bgColor = [0.01, 0.012, 0.024];
        try { comp.renderer = "ADBE Standard 3d"; } catch (e) {}

        var ctrl = comp.layers.addNull(duration);
        ctrl.name = "AW_Control";
        ctrl.label = 14;
        ctrl.property("ADBE Transform Group").property("ADBE Position").setValue([compW * 0.5, compH * 0.5]);

        var cfx = ctrl.property("ADBE Effect Parade");
        addDropdown(cfx, "推进模式 / Flow Style", FLOW_3D_ITEMS, opts.flow3D || 1);
        addDropdown(cfx, "流动方向 / Direction", DIR_3D_ITEMS, opts.dir3D || 1);
        addDropdown(cfx, "配色预设 / Palette", PALETTE_ITEMS, opts.palette || 1);
        addDropdown(cfx, "着色方式 / Color Mode", COLOR_3D_ITEMS, opts.colorMode3D || defaultColorMode);
        addSlider(cfx, "时间跨度(秒) / Time Span", opts.timeSpan || 3.6);
        addSlider(cfx, "时间偏移(秒) / Time Offset", 0.0);
        addSlider(cfx, "波峰高度 / Amplitude", 260.0);
        addSlider(cfx, "振幅曲线 / Power Curve", 1.25);
        addSlider(cfx, "底噪门限 / Noise Gate", 0.04);
        addSlider(cfx, "整体宽度 / Width", Math.round(compW * 0.74));
        addSlider(cfx, "纵深间距 / Depth Spacing", 52.0);
        addSlider(cfx, "阶梯落差 / Y Step", 15.0);
        addSlider(cfx, "低频起点(%) / Freq Min %", 0.0);
        addSlider(cfx, "高频终点(%) / Freq Max %", 100.0);
        addSlider(cfx, "曲线平滑度 / Curve Smooth", 68.0);
        addSlider(cfx, "频域平滑 / Freq Smooth", 1.0);
        addSlider(cfx, "时间平滑 / Time Smooth", 1.0);
        addSlider(cfx, "边缘收束 / Edge Taper", isJoyDiv ? 55.0 : 22.0);
        addSlider(cfx, "线条粗细 / Stroke Width", isJoyDiv ? 2.6 : 3.0);
        addCheckbox(cfx, "遮挡填充开关 / Occlusion Fill", opts.occlusionFill !== false);
        addSlider(cfx, "填充不透明度 / Fill Opacity", 96.0);
        addColor(cfx, "填充颜色 / Fill Color", isJoyDiv ? [0.008, 0.008, 0.010, 1] : [0.010, 0.014, 0.032, 1]);
        addSlider(cfx, "远端渐隐 / Depth Fade", isJoyDiv ? 28.0 : 66.0);
        addSlider(cfx, "视角俯仰 / Cam Pitch", (opts.dir3D === 3 || opts.dir3D === 4) ? -4.0 : -24.0);
        addSlider(cfx, "视角偏航 / Cam Yaw", 0.0);
        addSlider(cfx, "镜头距离 / Cam Distance", (opts.dir3D === 3 || opts.dir3D === 4) ? 1960.0 : 1980.0);
        addSlider(cfx, "镜头高度偏移 / Cam Offset Y", (opts.dir3D === 3 || opts.dir3D === 4) ? 10.0 : 50.0);
        addCheckbox(cfx, "辉光开关 / Glow On", opts.enableGlow !== false);
        addSlider(cfx, "辉光强度 / Glow Intensity", isJoyDiv ? 0.35 : 0.88);
        addSlider(cfx, "辉光半径 / Glow Radius", 28.0);
        addSlider(cfx, "能量发光联动 / Beat Glow Boost", 0.55);
        addCheckbox(cfx, "标尺网格显示 / Show Grid", opts.showGrid !== false);
        addSlider(cfx, "背景透明度 / BG Opacity", 100.0);
        addColor(cfx, "自定义前色 / Custom Front", [0.85, 0.97, 1.00, 1]);
        addColor(cfx, "自定义中色 / Custom Mid", [0.22, 0.54, 0.96, 1]);
        addColor(cfx, "自定义后色 / Custom Back", [0.09, 0.11, 0.35, 1]);

        // Bake Live RMS as native AE keyframes via setValuesAtTimes (0 JSON marshals on all 36 ridges + Glow!)
        var rmsSlider = addSlider(cfx, "当前能量(只读) / Live RMS", 0.0);
        if (meta.rmsTimes && meta.rmsValues && meta.rmsTimes.length > 0) {
            rmsSlider.property(1).setValuesAtTimes(meta.rmsTimes, meta.rmsValues);
        } else if (vecSourceInfo && vecSourceInfo.legacyName) {
            rmsSlider.property(1).expression = [
                'var d = footage("' + vecSourceInfo.legacyName.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '").sourceData;',
                'if (time < 0 || time > d.duration || d.frames <= 0) { 0; } else {',
                '  var fIdx = clamp(time * d.fps, 0, d.frames - 1);',
                '  var f0 = Math.floor(fIdx); var f1 = Math.min(d.frames - 1, f0 + 1);',
                '  var v0 = (d.rms.charCodeAt(f0) - d.encBase) / d.encMax;',
                '  var v1 = (d.rms.charCodeAt(f1) - d.encBase) / d.encMax;',
                '  v0 + (v1 - v0) * (fIdx - f0);',
                '}'
            ].join("\n");
        }

        // --------------------------------------------------------------------
        // Step B: Create Master Single-Ridge Precomp (GPU Engine OR Chunked Vector Engine)
        // --------------------------------------------------------------------
        var preComp;
        if (useGPU) {
            preComp = build3DRidgeSrcGPU(preCompName, compName, baseName, meta, assetFolder, specItem, preW, preH, baseLineY, baseWaveW, duration, fps);
        } else {
            preComp = build3DRidgeSrcVector(preCompName, compName, meta, assetFolder, vecSourceInfo, preW, preH, baseLineY, baseWaveW, duration, fps);
        }

        // --------------------------------------------------------------------
        // Step C: Populate Main 3D Comp (BG, Camera, N Time-Remapped 3D Ridges, Labels, PostFX)
        // --------------------------------------------------------------------
        var bgLayer = comp.layers.addSolid([0.010, 0.014, 0.032], "AW_3D_BG", compW, compH, 1.0, duration);
        bgLayer.label = 8;
        bgLayer.moveToEnd();
        var ramp = bgLayer.property("ADBE Effect Parade").addProperty("ADBE Ramp");
        ramp.name = "AW_BG_Ramp";
        ramp.property("ADBE Ramp-0001").setValue([compW * 0.5, 0]);
        ramp.property("ADBE Ramp-0003").setValue([compW * 0.5, compH]);
        ramp.property("ADBE Ramp-0005").setValue(2); // Radial
        ramp.property("ADBE Ramp-0002").expression = [
            'var p = Math.round(thisComp.layer("AW_Control").effect("配色预设 / Palette")(1));',
            'if (p === 6) [0.015, 0.015, 0.018, 1];',
            'else if (p === 2 || p === 5) [0.055, 0.016, 0.032, 1];',
            'else if (p === 3) [0.015, 0.042, 0.062, 1];',
            'else if (p === 4) [0.050, 0.012, 0.070, 1];',
            'else [0.020, 0.036, 0.088, 1];'
        ].join("\n");
        ramp.property("ADBE Ramp-0004").expression =
            'thisComp.layer("AW_Control").effect("填充颜色 / Fill Color")(1);';
        bgLayer.property("ADBE Transform Group").property("ADBE Opacity").expression =
            'clamp(thisComp.layer("AW_Control").effect("背景透明度 / BG Opacity")(1), 0, 100);';

        if (opts.importAudio && audioItem) {
            var audioLyr = comp.layers.add(audioItem, duration);
            audioLyr.name = "AW_Audio";
            audioLyr.moveToEnd();
            audioLyr.label = 7;
        }

        // Camera Rig
        var camRig = comp.layers.addNull(duration);
        camRig.name = "AW_Camera_Rig";
        camRig.threeDLayer = true;
        camRig.label = 4;
        var rigTf = camRig.property("ADBE Transform Group");
        rigTf.property("ADBE Position").expression = [
            'var C = thisComp.layer("AW_Control");',
            '[thisComp.width * 0.5, thisComp.height * 0.5 + C.effect("镜头高度偏移 / Cam Offset Y")(1), 0];'
        ].join("\n");
        rigTf.property("ADBE Rotate X").expression =
            'thisComp.layer("AW_Control").effect("视角俯仰 / Cam Pitch")(1);';
        rigTf.property("ADBE Rotate Y").expression =
            'thisComp.layer("AW_Control").effect("视角偏航 / Cam Yaw")(1);';

        var cam = comp.layers.addCamera("AW_Camera", [compW * 0.5, compH * 0.5]);
        cam.parent = camRig;
        cam.label = 4;
        cam.property("ADBE Transform Group").property("ADBE Anchor Point").setValue([0, 0, 0]);
        cam.property("ADBE Transform Group").property("ADBE Position").expression = [
            'var d = Math.max(300, thisComp.layer("AW_Control").effect("镜头距离 / Cam Distance")(1));',
            '[0, 0, -d];'
        ].join("\n");
        cam.property("ADBE Camera Options Group").property("ADBE Camera Zoom").setValue(compW * 0.92);

        // Waterfall Group Null
        var ridgeParent = comp.layers.addNull(duration);
        ridgeParent.name = "AW_Waterfall_Group";
        ridgeParent.threeDLayer = true;
        ridgeParent.label = 10;
        ridgeParent.property("ADBE Transform Group").property("ADBE Position").setValue([compW * 0.5, compH * 0.5, 0]);

        // Integer-cycle + frame-grid quantized timing header: ZERO IEEE-754 drift -> ~97% AE frame-cache hit rate!
        function makeRidgeTimingHeader(k) {
            return [
                'var C = thisComp.layer("AW_Control");',
                'var N = ' + ridgeCount + ';',
                'var k = ' + k + ';',
                'var flowMode = Math.round(C.effect("推进模式 / Flow Style")(1));',
                'var span = Math.max(0.25, C.effect("时间跨度(秒) / Time Span")(1));',
                'var tNow = time + C.effect("时间偏移(秒) / Time Offset")(1);',
                'var stepDur = span / N;',
                'var posIdx, tRaw;',
                'if (flowMode === 1) {',
                '  var u = tNow / stepDur;',
                '  var cycle = Math.floor((u + k) / N);',
                '  posIdx = (u + k) - cycle * N;',
                '  tRaw = (cycle * N - k) * stepDur;',
                '} else {',
                '  posIdx = k;',
                '  tRaw = tNow - k * stepDur;',
                '}',
                'var tSample = Math.round(tRaw * ' + fps + ') / ' + fps + ';',
                'var depthFrac = posIdx / Math.max(1, N - 1);'
            ].join("\n");
        }

        // Outer Width scale expression (adjusting Width scales GPU layers without invalidating precomp cache!)
        var outerScaleExpr = [
            'var w = Math.max(100, thisComp.layer("AW_Control").effect("整体宽度 / Width")(1));',
            '[(w / ' + baseWaveW + ') * 100, 100, 100];'
        ].join("\n");

        // Create N lightweight Time-Remapped 3D Precomp Ridges
        for (var k = 0; k < ridgeCount; k++) {
            var ridge = comp.layers.add(preComp, duration);
            ridge.name = "AW_Ridge_" + pad2(k + 1);
            ridge.threeDLayer = true;
            ridge.parent = ridgeParent;
            ridge.label = 10;
            if (k >= 1) ridge.shy = true;

            ridge.timeRemapEnabled = true;
            ridge.property("ADBE Time Remapping").expression = [
                makeRidgeTimingHeader(k),
                '(tSample <= 0) ? 0 : clamp(tSample, 0, Math.max(0, source.duration - thisComp.frameDuration));'
            ].join("\n");

            var rTf = ridge.property("ADBE Transform Group");
            rTf.property("ADBE Anchor Point").setValue([preW * 0.5, baseLineY, 0]);
            rTf.property("ADBE Scale").expression = outerScaleExpr;

            rTf.property("ADBE Position").expression = [
                makeRidgeTimingHeader(k),
                'var dir = Math.round(C.effect("流动方向 / Direction")(1));',
                'var zStep = C.effect("纵深间距 / Depth Spacing")(1);',
                'var yStep = C.effect("阶梯落差 / Y Step")(1);',
                'var centered = posIdx - (N - 1) * 0.5;',
                'if (dir === 1) {',
                '  [0, -centered * yStep, centered * zStep];',
                '} else if (dir === 2) {',
                '  [0, centered * yStep, -centered * zStep];',
                '} else if (dir === 3) {',
                '  [0, centered * yStep * 1.45, -centered * Math.max(2.0, zStep * 0.12)];',
                '} else if (dir === 4) {',
                '  [0, -centered * yStep * 1.45, centered * Math.max(2.0, zStep * 0.12)];',
                '} else {',
                '  [-centered * zStep * 0.9, -centered * yStep * 0.35, centered * zStep * 0.65];',
                '}'
            ].join("\n");

            rTf.property("ADBE Rotate Y").expression = [
                'var dir = Math.round(thisComp.layer("AW_Control").effect("流动方向 / Direction")(1));',
                '(dir === 5) ? 38 : 0;'
            ].join("\n");

            rTf.property("ADBE Opacity").expression = [
                makeRidgeTimingHeader(k),
                'var fadeAmt = clamp(C.effect("远端渐隐 / Depth Fade")(1), 0, 100) / 100;',
                'var edgeFade = 1.0;',
                'if (flowMode === 1) {',
                '  var fIn = linear(posIdx, 0, Math.min(2.0, N * 0.08), 0, 1);',
                '  var fOut = linear(posIdx, Math.max(0, N - Math.min(3.0, N * 0.12)), N, 1, 0);',
                '  edgeFade = fIn * fOut;',
                '}',
                'var depthAlpha = 1.0 - fadeAmt * Math.pow(depthFrac, 1.35);',
                'clamp(edgeFade * depthAlpha * 100, 0, 100);'
            ].join("\n");

            // GPU ADBE Tint with baked native RMS keyframe lookup + lazy single-palette selection!
            var tint = ridge.property("ADBE Effect Parade").addProperty("ADBE Tint");
            tint.name = "AW_RidgeColor";
            tint.property("ADBE Tint-0001").expression =
                'thisComp.layer("AW_Control").effect("填充颜色 / Fill Color")(1);';
            tint.property("ADBE Tint-0003").setValue(100);
            tint.property("ADBE Tint-0002").expression = [
                makeRidgeTimingHeader(k),
                'var p = Math.round(C.effect("配色预设 / Palette")(1));',
                'var cmode = Math.round(C.effect("着色方式 / Color Mode")(1));',
                'var rms = (tSample > 0) ? C.effect("当前能量(只读) / Live RMS")(1).valueAtTime(clamp(tSample, 0, thisComp.duration)) : 0;',
                'function sample5(stops, t) {',
                '  var tt = clamp(t, 0, 1) * 4;',
                '  var i0 = Math.min(3, Math.floor(tt));',
                '  return linear(tt - i0, 0, 1, stops[i0], stops[i0 + 1]);',
                '}',
                'var col;',
                'if (p === 7) {',
                '  var cF = C.effect("自定义前色 / Custom Front")(1);',
                '  var cM = C.effect("自定义中色 / Custom Mid")(1);',
                '  var cB = C.effect("自定义后色 / Custom Back")(1);',
                '  var s = (cmode === 3) ? (1 - rms) : ((cmode === 1) ? clamp(depthFrac * 0.85 - rms * 0.25 + 0.15, 0, 1) : depthFrac);',
                '  if (cmode === 4) col = cF;',
                '  else col = (s < 0.5) ? linear(s * 2, 0, 1, cF, cM) : linear((s - 0.5) * 2, 0, 1, cM, cB);',
                '} else {',
                PALETTE_PICKER_EXPR,
                '  var pal = pickPalette(p);',
                '  if (cmode === 4) {',
                '    col = pal[4];',
                '  } else if (cmode === 2) {',
                '    col = sample5(pal, linear(depthFrac, 0, 1, 0.96, 0.22));',
                '  } else if (cmode === 3) {',
                '    col = sample5(pal, linear(rms, 0, 1, 0.22, 1.0));',
                '  } else {',
                '    col = sample5(pal, clamp(linear(depthFrac, 0, 1, 0.84, 0.24) + rms * 0.26, 0.15, 1.0));',
                '  }',
                '}',
                'col;'
            ].join("\n");
        }

        // 3D Frequency Ticks along Front Baseline
        var ticks = meta.freqTicks || [];
        for (var ti = 0; ti < ticks.length; ti++) {
            var tk = ticks[ti];
            var tLyr = comp.layers.addText(tk.label);
            tLyr.name = "AW_3D_Label_" + tk.label;
            tLyr.threeDLayer = true;
            tLyr.parent = ridgeParent;
            tLyr.shy = true;
            tLyr.label = 9;
            var td = tLyr.property("ADBE Text Properties").property("ADBE Text Document").value;
            td.fontSize = 22;
            td.fillColor = [0.78, 0.88, 1.0];
            td.justification = ParagraphJustification.CENTER_JUSTIFY;
            tLyr.property("ADBE Text Properties").property("ADBE Text Document").setValue(td);

            tLyr.property("ADBE Transform Group").property("ADBE Position").expression = [
                'var C = thisComp.layer("AW_Control");',
                'var dir = Math.round(C.effect("流动方向 / Direction")(1));',
                'var f0 = clamp(C.effect("低频起点(%) / Freq Min %")(1), 0, 92) / 100;',
                'var f1 = clamp(C.effect("高频终点(%) / Freq Max %")(1), f0 * 100 + 4, 100) / 100;',
                'var u = (' + tk.norm.toFixed(5) + ' - f0) / Math.max(0.02, f1 - f0);',
                'var W = Math.max(100, C.effect("整体宽度 / Width")(1));',
                'var N = ' + ridgeCount + ';',
                'var zStep = C.effect("纵深间距 / Depth Spacing")(1);',
                'var yStep = C.effect("阶梯落差 / Y Step")(1);',
                'var half = (N - 1) * 0.5;',
                'var x = (u - 0.5) * W;',
                'if (dir === 1 || dir === 2) [x, half * yStep + 62, -half * zStep - 20];',
                'else if (dir === 3 || dir === 4) [x, half * yStep * 1.45 + 62, -half * Math.max(2.0, zStep * 0.12) - 10];',
                'else [x * 0.8, half * yStep * 0.35 + 68, -half * zStep * 0.65 - 20];'
            ].join("\n");

            tLyr.property("ADBE Transform Group").property("ADBE Opacity").expression = [
                'var C = thisComp.layer("AW_Control");',
                'if (C.effect("标尺网格显示 / Show Grid")(1) < 0.5) { 0; } else {',
                '  var f0 = clamp(C.effect("低频起点(%) / Freq Min %")(1), 0, 92) / 100;',
                '  var f1 = clamp(C.effect("高频终点(%) / Freq Max %")(1), f0 * 100 + 4, 100) / 100;',
                '  var u = (' + tk.norm.toFixed(5) + ' - f0) / Math.max(0.02, f1 - f0);',
                '  (u >= 0.02 && u <= 0.98) ? 65 : 0;',
                '}'
            ].join("\n");
        }

        // 2D PostFX Adjustment Layer (Beat-Reactive Glow on top of all 3D layers)
        var fxLayer = comp.layers.addSolid([1, 1, 1], "AW_3D_PostFX", compW, compH, 1.0, duration);
        fxLayer.adjustmentLayer = true;
        fxLayer.label = 5;
        fxLayer.moveToBeginning();

        var glow = fxLayer.property("ADBE Effect Parade").addProperty("ADBE Glo2");
        glow.name = "AW_Glow";
        glow.property("ADBE Glo2-0002").setValue(42);
        glow.property("ADBE Glo2-0003").expression =
            'Math.max(0, thisComp.layer("AW_Control").effect("辉光半径 / Glow Radius")(1));';
        glow.property("ADBE Glo2-0004").expression = [
            'var C = thisComp.layer("AW_Control");',
            'if (C.effect("辉光开关 / Glow On")(1) < 0.5) {',
            '  0;',
            '} else {',
            '  var tNow = clamp(time + C.effect("时间偏移(秒) / Time Offset")(1), 0, thisComp.duration);',
            '  var rms = C.effect("当前能量(只读) / Live RMS")(1).valueAtTime(tNow);',
            '  var baseG = Math.max(0, C.effect("辉光强度 / Glow Intensity")(1));',
            '  var boost = Math.max(0, C.effect("能量发光联动 / Beat Glow Boost")(1));',
            '  baseG * (1.0 + boost * rms);',
            '}'
        ].join("\n");

        ctrl.moveToBeginning();
        comp.hideShyLayers = true;

        return comp;
    }

    // ------------------------------------------------------------------------
    // Master Build Pipeline (Called by UI Button OR Headless Automation)
    // ------------------------------------------------------------------------
    function executeBuild(opts, onProgress) {
        function log(msg) {
            if (typeof onProgress === "function") onProgress(msg);
        }

        ensureJsExpressionEngine();

        var need2D = (opts.mode === 2 || opts.mode === 3);
        var need3D = (opts.mode === 1 || opts.mode === 3);
        var use3DGPU = (opts.engine3D !== 2);
        var needVectorData = (need3D && !use3DGPU);

        var meta;
        if (opts.existingMetaPath) {
            log("正在读取已有频谱分析数据...");
            var mf = new File(opts.existingMetaPath);
            var mtxt = readTextFile(mf);
            if (!mtxt) throw new Error("无法读取元数据文件: " + opts.existingMetaPath);
            meta = jsonParse(mtxt);
            var mdir = mf.parent.fsName;
            if (!meta.spectrogramPng || !new File(meta.spectrogramPng).exists) {
                meta.spectrogramPng = mdir + "/spectrogram_raw.png";
            }
            if (meta.dataJson && !new File(meta.dataJson).exists) {
                meta.dataJson = mdir + "/waterfall_data.json";
            }
            if (meta.aeAudioPath && !new File(meta.aeAudioPath).exists) {
                var tryWav = new File(mdir + "/audio_ae.wav");
                if (tryWav.exists) meta.aeAudioPath = tryWav.fsName;
            }
            if (needVectorData && (!meta.vectorChunks || meta.vectorChunks.length === 0) && (!meta.dataJson || !new File(meta.dataJson).exists)) {
                throw new Error("当前缓存数据由 GPU/2D 模式生成，不含矢量引擎分片数据。\n请切换为「GPU 引擎」，或重新选择原音频文件生成。");
            }
        } else {
            if (!opts.audioPath) throw new Error("请先选择音频文件，或点击「从合成选取音频」。");
            var af = new File(opts.audioPath);
            if (!af.exists) throw new Error("找不到音频文件: " + opts.audioPath);

            var outDir = opts.outputDir;
            if (!outDir) {
                var stem = sanitizeFolderName(af.displayName.replace(/\.[^\.]+$/, ""));
                outDir = af.parent.fsName + "/AudioWaterfall_Assets/" + stem;
            }

            var jobCfg = {
                audio_path: af.fsName,
                output_dir: outDir,
                sample_rate: opts.sampleRate || 44100,
                fps: opts.fps || 30,
                json_fps: opts.jsonFps || 30,
                spec_fps: opts.specFps || 60,
                spec_width: opts.specWidth || 2048,
                bins: opts.bins || 80,
                n_fft: opts.nFft || 4096,
                f_min: opts.fMin || 30,
                f_max: opts.fMax || 14000,
                freq_scale: opts.freqScale || "hybrid",
                tilt_db_per_oct: (opts.tilt !== undefined) ? opts.tilt : 3.2,
                min_db: (opts.minDb !== undefined) ? opts.minDb : -52,
                gamma: (opts.gamma !== undefined) ? opts.gamma : 1.65,
                attack: 0.72,
                release: 0.30,
                freq_smooth: 0.85,
                create_ae_wav: opts.importAudio !== false,
                need_vector_data: needVectorData,
                chunk_sec: 10.0,
                ffmpeg_path: opts.ffmpegExe || ""
            };

            log("正在通过 FFmpeg + Python 提取高精度 FFT 频谱...");
            var analyzerFile = findAnalyzerScript(opts.analyzerPath || getSetting("analyzerPath", ""));
            meta = runPythonAnalyzer(jobCfg, opts.pythonExe || getSetting("pythonPath", "python"), analyzerFile);
        }

        log("正在导入素材并构建 After Effects 合成...");
        app.beginUndoGroup("生成音频瀑布图 (Audio Waterfall)");
        var createdComps = [];
        try {
            var assetFolder = ensureProjectFolder("AudioWaterfall_Assets", null);
            var specItem = null;
            var vecSourceInfo = null;
            var audioItem = null;

            if (need2D || (need3D && use3DGPU)) {
                specItem = importOrReuseFootage(meta.spectrogramPng, assetFolder);
            }
            if (needVectorData) {
                var trackTag = sanitizeFolderName(String(meta.sourceName || "Audio").replace(/\.[^\.]+$/, "")).slice(0, 18);
                if (meta.vectorChunks && meta.vectorChunks.length > 0) {
                    var chunkFolder = ensureProjectFolder("VectorChunks_" + trackTag, assetFolder);
                    var chunkPrefix = "AW_Chunk_" + trackTag + "_";
                    for (var ci = 0; ci < meta.vectorChunks.length; ci++) {
                        var cItem = importOrReuseFootage(meta.vectorChunks[ci], chunkFolder);
                        var cTag = (ci < 10 ? "00" : (ci < 100 ? "0" : "")) + ci;
                        var desiredChunkName = chunkPrefix + cTag + ".json";
                        if (cItem.name !== desiredChunkName) {
                            cItem.name = desiredChunkName;
                        }
                    }
                    vecSourceInfo = {
                        chunked: true,
                        chunkPrefix: chunkPrefix,
                        framesPerChunk: Number(meta.vectorFramesPerChunk) || 300,
                        numChunks: meta.vectorChunks.length,
                        totalFrames: Number(meta.frames) || 1,
                        bins: Number(meta.bins) || 80,
                        jsonFps: Number(meta.jsonFps) || 30
                    };
                } else if (meta.dataJson && new File(meta.dataJson).exists) {
                    var legacyItem = importOrReuseFootage(meta.dataJson, assetFolder);
                    var desiredJsonName = "AW_Data_" + trackTag + ".json";
                    if (legacyItem.name === "waterfall_data.json") {
                        legacyItem.name = makeUniqueCompName(desiredJsonName);
                    }
                    vecSourceInfo = {
                        chunked: false,
                        legacyName: legacyItem.name
                    };
                } else {
                    throw new Error("未找到矢量引擎所需的频谱分片数据。");
                }
            }
            if (opts.importAudio !== false && meta.aeAudioPath && new File(meta.aeAudioPath).exists) {
                try {
                    audioItem = importOrReuseFootage(meta.aeAudioPath, assetFolder);
                } catch (audioErr) {
                    audioItem = null;
                }
            }

            if (need2D) {
                log("正在构建 2D 热力语谱瀑布合成...");
                createdComps.push(build2DSpectrogramComp(meta, opts, assetFolder, specItem, audioItem));
            }
            if (need3D) {
                log("正在构建 3D 瀑布合成 (" + (use3DGPU ? "GPU 引擎" : "矢量贝塞尔引擎") + ", " + (opts.ridgeCount || 36) + " 层)...");
                createdComps.push(build3DRidgeComp(meta, opts, assetFolder, specItem, vecSourceInfo, audioItem));
            }

            if (createdComps.length > 0) {
                createdComps[createdComps.length - 1].openInViewer();
            }
        } finally {
            app.endUndoGroup();
        }

        log("完成！已生成 " + createdComps.length + " 个瀑布图合成。");
        return {
            ok: true,
            meta: meta,
            comps: createdComps
        };
    }

    // Expose programmatic API for testing or batch pipelines
    $.global.AudioWaterfallAPI = {
        version: SCRIPT_VERSION,
        executeBuild: executeBuild,
        testEnvironment: testEnvironment
    };

    // If invoked headlessly by an automation runner, execute job and exit without UI
    if ($.global.__AW_HEADLESS_JOB__) {
        var headlessJob = $.global.__AW_HEADLESS_JOB__;
        delete $.global.__AW_HEADLESS_JOB__;
        $.global.__AW_HEADLESS_RESULT__ = executeBuild(headlessJob, null);
        return;
    }

    // ------------------------------------------------------------------------
    // Dockable ScriptUI Panel
    // ------------------------------------------------------------------------
    function buildUI(panelObj) {
        var pal = (panelObj instanceof Panel)
            ? panelObj
            : new Window("palette", SCRIPT_NAME + " v" + SCRIPT_VERSION, undefined, { resizeable: true });

        if (!pal) return null;

        pal.orientation = "column";
        pal.alignChildren = ["fill", "top"];
        pal.spacing = 7;
        pal.margins = 10;

        // Header
        var hdr = pal.add("group");
        hdr.orientation = "row";
        hdr.alignChildren = ["fill", "center"];
        var titleTxt = hdr.add("statictext", undefined, "Audio Waterfall 音频瀑布图生成器");
        titleTxt.graphics.font = ScriptUI.newFont(titleTxt.graphics.font.name, "Bold", 13);
        var verTxt = hdr.add("statictext", undefined, "v" + SCRIPT_VERSION);
        verTxt.alignment = ["right", "center"];

        // ---- Section 1: Audio Source ----
        var pSrc = pal.add("panel", undefined, "1. 音频源");
        pSrc.orientation = "column";
        pSrc.alignChildren = ["fill", "top"];
        pSrc.spacing = 5;
        pSrc.margins = [8, 12, 8, 8];

        var srcRow = pSrc.add("group");
        srcRow.orientation = "row";
        srcRow.alignChildren = ["fill", "center"];
        srcRow.spacing = 4;
        var etAudio = srcRow.add("edittext", undefined, getSetting("lastAudioPath", ""));
        etAudio.preferredSize = [200, 22];

        var srcBtnRow = pSrc.add("group");
        srcBtnRow.orientation = "row";
        srcBtnRow.alignChildren = ["fill", "center"];
        srcBtnRow.spacing = 4;
        var btnBrowseAudio = srcBtnRow.add("button", undefined, "浏览音频...");
        var btnCompAudio = srcBtnRow.add("button", undefined, "从当前合成拾取");
        var btnLoadMeta = srcBtnRow.add("button", undefined, "加载已有数据...");

        var existingMetaPath = "";
        var lblSourceHint = pSrc.add("statictext", undefined, "提示：选音频自动调用 FFmpeg+Python 计算精准 FFT");

        // ---- Section 2: Mode, Direction & Palette ----
        var pMode = pal.add("panel", undefined, "2. 瀑布图形态与视觉预设");
        pMode.orientation = "column";
        pMode.alignChildren = ["fill", "top"];
        pMode.spacing = 5;
        pMode.margins = [8, 12, 8, 8];

        function addLabeledDropdown(parent, label, items, defaultIdx) {
            var g = parent.add("group");
            g.orientation = "row";
            g.alignChildren = ["left", "center"];
            g.spacing = 6;
            var lb = g.add("statictext", undefined, label);
            lb.preferredSize = [76, 18];
            var dd = g.add("dropdownlist", undefined, items);
            dd.alignment = ["fill", "center"];
            dd.selection = clampNum(defaultIdx || 0, 0, items.length - 1);
            return dd;
        }

        var ddMode = addLabeledDropdown(pMode, "生成模式:", MODE_ITEMS, Number(getSetting("modeIdx", "0")));
        var ddEngine3D = addLabeledDropdown(pMode, "3D 引擎:", ENGINE_3D_ITEMS, Number(getSetting("engine3DIdx", "0")));
        var ddDir3D = addLabeledDropdown(pMode, "3D 方向:", DIR_3D_ITEMS, Number(getSetting("dir3DIdx", "0")));
        var ddDir2D = addLabeledDropdown(pMode, "2D 方向:", DIR_2D_ITEMS, Number(getSetting("dir2DIdx", "0")));
        var ddFlow3D = addLabeledDropdown(pMode, "3D 推进:", FLOW_3D_ITEMS, 0);
        var ddPalette = addLabeledDropdown(pMode, "配色预设:", PALETTE_ITEMS, Number(getSetting("paletteIdx", "0")));

        // ---- Section 3: Comp, FFT Resolution & Sampling Rate ----
        var pCfg = pal.add("panel", undefined, "3. 合成、采样率与 FFT 分辨率");
        pCfg.orientation = "column";
        pCfg.alignChildren = ["fill", "top"];
        pCfg.spacing = 5;
        pCfg.margins = [8, 12, 8, 8];

        var resItems = ["1920 × 1080", "2560 × 1440", "3840 × 2160", "1080 × 1920", "跟随当前活动合成"];
        var ddRes = addLabeledDropdown(pCfg, "合成尺寸:", resItems, 0);
        var ddFreqScale = addLabeledDropdown(pCfg, "频率刻度:", FREQ_SCALE_ITEMS, 0);
        var ddSampleRate = addLabeledDropdown(pCfg, "音频采样率:", SAMPLE_RATE_ITEMS, Number(getSetting("sampleRateIdx", "0")));
        var ddFftSize = addLabeledDropdown(pCfg, "FFT 分辨率:", FFT_SIZE_ITEMS, Number(getSetting("fftIdx", "2")));
        var ddSpecWidth = addLabeledDropdown(pCfg, "贴图频域宽:", SPEC_WIDTH_ITEMS, Number(getSetting("specWidthIdx", "2")));

        var rowSamp = pCfg.add("group");
        rowSamp.orientation = "row";
        rowSamp.alignChildren = ["left", "center"];
        rowSamp.spacing = 5;
        rowSamp.add("statictext", undefined, "贴图时采:");
        var ddSpecFps = rowSamp.add("dropdownlist", undefined, SPEC_FPS_ITEMS);
        ddSpecFps.selection = clampNum(Number(getSetting("specFpsIdx", "1")), 0, SPEC_FPS_ITEMS.length - 1);
        ddSpecFps.preferredSize = [96, 22];
        rowSamp.add("statictext", undefined, "矢量时采:");
        var ddJsonFps = rowSamp.add("dropdownlist", undefined, JSON_FPS_ITEMS);
        ddJsonFps.selection = clampNum(Number(getSetting("jsonFpsIdx", "1")), 0, JSON_FPS_ITEMS.length - 1);
        ddJsonFps.preferredSize = [96, 22];

        var lblFftInfo = pCfg.add("statictext", undefined, "频率步长 Δf ≈ 10.8 Hz | 窗长 92.9 ms | Nyquist 22.1 kHz");

        function updateFftInfoLabel() {
            var sr = SAMPLE_RATE_VALS[ddSampleRate.selection ? ddSampleRate.selection.index : 0] || 44100;
            var nfft = FFT_SIZE_VALS[ddFftSize.selection ? ddFftSize.selection.index : 2] || 4096;
            var df = (sr / nfft).toFixed(1);
            var winMs = ((nfft / sr) * 1000).toFixed(1);
            var nyq = (sr / 2000).toFixed(1);
            lblFftInfo.text = "频率步长 Δf ≈ " + df + " Hz | 窗长 " + winMs + " ms | Nyquist " + nyq + " kHz";
        }
        ddSampleRate.onChange = updateFftInfoLabel;
        ddFftSize.onChange = updateFftInfoLabel;
        updateFftInfoLabel();

        var rowNum1 = pCfg.add("group");
        rowNum1.orientation = "row";
        rowNum1.alignChildren = ["left", "center"];
        rowNum1.spacing = 5;
        rowNum1.add("statictext", undefined, "帧率:");
        var etFps = rowNum1.add("edittext", undefined, "30");
        etFps.preferredSize = [42, 22];
        rowNum1.add("statictext", undefined, "时间窗(秒):");
        var etSpan = rowNum1.add("edittext", undefined, "4.0");
        etSpan.preferredSize = [48, 22];
        rowNum1.add("statictext", undefined, "3D层数:");
        var etRidges = rowNum1.add("edittext", undefined, "36");
        etRidges.preferredSize = [44, 22];

        var rowNum2 = pCfg.add("group");
        rowNum2.orientation = "row";
        rowNum2.alignChildren = ["left", "center"];
        rowNum2.spacing = 5;
        rowNum2.add("statictext", undefined, "频段Hz:");
        var etFMin = rowNum2.add("edittext", undefined, "30");
        etFMin.preferredSize = [46, 22];
        rowNum2.add("statictext", undefined, "~");
        var etFMax = rowNum2.add("edittext", undefined, "14000");
        etFMax.preferredSize = [58, 22];
        rowNum2.add("statictext", undefined, "高频补偿:");
        var etTilt = rowNum2.add("edittext", undefined, "3.2");
        etTilt.preferredSize = [46, 22];

        var rowNum3 = pCfg.add("group");
        rowNum3.orientation = "row";
        rowNum3.alignChildren = ["left", "center"];
        rowNum3.spacing = 5;
        rowNum3.add("statictext", undefined, "3D频点数:");
        var etBins = rowNum3.add("edittext", undefined, "80");
        etBins.preferredSize = [44, 22];
        rowNum3.add("statictext", undefined, "底噪dB:");
        var etMinDb = rowNum3.add("edittext", undefined, "-52");
        etMinDb.preferredSize = [48, 22];
        rowNum3.add("statictext", undefined, "对比度:");
        var etGamma = rowNum3.add("edittext", undefined, "1.65");
        etGamma.preferredSize = [50, 22];

        var chkRow1 = pCfg.add("group");
        chkRow1.orientation = "row";
        chkRow1.spacing = 10;
        var cbGlow = chkRow1.add("checkbox", undefined, "启用辉光 Glow");
        cbGlow.value = true;
        var cbOcclusion = chkRow1.add("checkbox", undefined, "3D 遮挡填充");
        cbOcclusion.value = true;

        var chkRow2 = pCfg.add("group");
        chkRow2.orientation = "row";
        chkRow2.spacing = 10;
        var cbGrid = chkRow2.add("checkbox", undefined, "频率标尺网格");
        cbGrid.value = true;
        var cbImportAudio = chkRow2.add("checkbox", undefined, "导入同步音轨");
        cbImportAudio.value = true;

        // ---- Section 4: Actions & Status ----
        var actRow = pal.add("group");
        actRow.orientation = "row";
        actRow.alignChildren = ["fill", "center"];
        actRow.spacing = 6;
        var btnGenerate = actRow.add("button", undefined, "生成瀑布图");
        btnGenerate.preferredSize = [170, 30];
        var btnEnv = actRow.add("button", undefined, "环境设置");
        btnEnv.preferredSize = [82, 30];

        var lblStatus = pal.add("statictext", undefined, "就绪 — 生成后可在 AW_Control 空对象实时调参并 K 帧");
        lblStatus.characters = 44;

        // Mode-dependent enable/disable helper
        function syncModeControls() {
            var m = ddMode.selection ? ddMode.selection.index : 0;
            var eng = ddEngine3D.selection ? ddEngine3D.selection.index : 0; // 0=GPU, 1=Vector
            var use3D = (m === 0 || m === 2);
            var use2D = (m === 1 || m === 2);
            var useVector3D = (use3D && eng === 1);
            var useSpecTex = (use2D || (use3D && eng === 0));
            ddEngine3D.enabled = use3D;
            ddDir3D.enabled = use3D;
            ddFlow3D.enabled = use3D;
            etRidges.enabled = use3D;
            cbOcclusion.enabled = use3D;
            ddJsonFps.enabled = useVector3D;
            etBins.enabled = useVector3D;
            ddDir2D.enabled = use2D;
            ddSpecWidth.enabled = useSpecTex;
            ddSpecFps.enabled = useSpecTex;
        }
        ddMode.onChange = syncModeControls;
        ddEngine3D.onChange = syncModeControls;
        syncModeControls();

        // Button Handlers
        btnBrowseAudio.onClick = function () {
            var f = File.openDialog("选择音频或视频文件", isWindows()
                ? "Audio/Video:*.flac;*.wav;*.mp3;*.m4a;*.aac;*.ogg;*.opus;*.mp4;*.mov,All Files:*.*"
                : undefined, false);
            if (f) {
                existingMetaPath = "";
                etAudio.text = f.fsName;
                lblSourceHint.text = "已选音频：" + f.displayName;
            }
        };

        btnCompAudio.onClick = function () {
            var p = getActiveCompAudioFilePath();
            if (p) {
                existingMetaPath = "";
                etAudio.text = p;
                lblSourceHint.text = "已从当前合成获取音频路径";
            } else {
                alert("未在当前活动合成中找到带有磁盘源文件的音频图层。\n请选中音频图层，或直接点击「浏览音频...」。", SCRIPT_NAME);
            }
        };

        btnLoadMeta.onClick = function () {
            var f = File.openDialog("选择已生成的 waterfall_meta.json", isWindows()
                ? "Waterfall Metadata:waterfall_meta.json;*.json"
                : undefined, false);
            if (f) {
                existingMetaPath = f.fsName;
                etAudio.text = f.fsName;
                lblSourceHint.text = "快速模式：复用已有频谱分析数据，无需重复计算";
            }
        };

        btnEnv.onClick = function () {
            var dlg = new Window("dialog", "Python / FFmpeg 环境设置");
            dlg.orientation = "column";
            dlg.alignChildren = ["fill", "top"];
            dlg.spacing = 8;
            dlg.margins = 12;

            function addPathRow(lbl, val, isFile) {
                var g = dlg.add("group");
                g.orientation = "row";
                g.alignChildren = ["left", "center"];
                var t = g.add("statictext", undefined, lbl);
                t.preferredSize = [95, 18];
                var e = g.add("edittext", undefined, val);
                e.preferredSize = [240, 22];
                if (isFile) {
                    var b = g.add("button", undefined, "...");
                    b.preferredSize = [28, 22];
                    b.onClick = function () {
                        var picked = File.openDialog("选择 " + lbl);
                        if (picked) e.text = picked.fsName;
                    };
                }
                return e;
            }

            var ePy = addPathRow("Python 路径:", getSetting("pythonPath", "python"), true);
            var eFf = addPathRow("FFmpeg 路径:", getSetting("ffmpegPath", ""), true);
            var defaultAn = findAnalyzerScript(getSetting("analyzerPath", ""));
            var eAn = addPathRow("分析脚本路径:", getSetting("analyzerPath", defaultAn ? defaultAn.fsName : ""), true);

            var infoTxt = dlg.add("statictext", undefined, "留空 FFmpeg 表示自动使用系统 PATH 中的 ffmpeg。", { multiline: true });
            infoTxt.preferredSize = [360, 22];

            var btns = dlg.add("group");
            btns.orientation = "row";
            btns.alignment = ["right", "center"];
            var bTest = btns.add("button", undefined, "检测环境");
            var bOk = btns.add("button", undefined, "保存", { name: "ok" });
            var bCancel = btns.add("button", undefined, "取消", { name: "cancel" });

            bTest.onClick = function () {
                saveSetting("pythonPath", trimStr(ePy.text) || "python");
                saveSetting("ffmpegPath", trimStr(eFf.text));
                saveSetting("analyzerPath", trimStr(eAn.text));
                var r = testEnvironment(ePy.text, eFf.text);
                alert(r.message, r.ok ? "环境检测通过" : "环境检测提示");
            };

            if (dlg.show() === 1) {
                saveSetting("pythonPath", trimStr(ePy.text) || "python");
                saveSetting("ffmpegPath", trimStr(eFf.text));
                saveSetting("analyzerPath", trimStr(eAn.text));
            }
        };

        btnGenerate.onClick = function () {
            try {
                var modeIdx = ddMode.selection ? ddMode.selection.index : 0; // 0=3D, 1=2D, 2=Both
                var eng3DIdx = ddEngine3D.selection ? ddEngine3D.selection.index : 0; // 0=GPU, 1=Vector
                var dir3DIdx = ddDir3D.selection ? ddDir3D.selection.index : 0;
                var dir2DIdx = ddDir2D.selection ? ddDir2D.selection.index : 0;
                var flow3DIdx = ddFlow3D.selection ? ddFlow3D.selection.index : 0;
                var palIdx = ddPalette.selection ? ddPalette.selection.index : 0;
                var scaleIdx = ddFreqScale.selection ? ddFreqScale.selection.index : 0;
                var resIdx = ddRes.selection ? ddRes.selection.index : 0;
                var srIdx = ddSampleRate.selection ? ddSampleRate.selection.index : 0;
                var fftIdx = ddFftSize.selection ? ddFftSize.selection.index : 2;
                var swIdx = ddSpecWidth.selection ? ddSpecWidth.selection.index : 2;
                var sfIdx = ddSpecFps.selection ? ddSpecFps.selection.index : 1;
                var jfIdx = ddJsonFps.selection ? ddJsonFps.selection.index : 1;

                var cw = 1920, ch = 1080;
                var fpsVal = parseFloat(etFps.text) || 30;
                if (resIdx === 1) { cw = 2560; ch = 1440; }
                else if (resIdx === 2) { cw = 3840; ch = 2160; }
                else if (resIdx === 3) { cw = 1080; ch = 1920; }
                else if (resIdx === 4 && app.project.activeItem instanceof CompItem) {
                    cw = app.project.activeItem.width;
                    ch = app.project.activeItem.height;
                    fpsVal = app.project.activeItem.frameRate;
                }

                var inputText = trimStr(etAudio.text);
                var isMetaFile = (existingMetaPath && existingMetaPath === inputText) || /waterfall_meta\.json$/i.test(inputText);

                saveSetting("lastAudioPath", inputText);
                saveSetting("modeIdx", modeIdx);
                saveSetting("engine3DIdx", eng3DIdx);
                saveSetting("dir3DIdx", dir3DIdx);
                saveSetting("dir2DIdx", dir2DIdx);
                saveSetting("paletteIdx", palIdx);
                saveSetting("sampleRateIdx", srIdx);
                saveSetting("fftIdx", fftIdx);
                saveSetting("specWidthIdx", swIdx);
                saveSetting("specFpsIdx", sfIdx);
                saveSetting("jsonFpsIdx", jfIdx);

                var opts = {
                    mode: modeIdx + 1, // 1=3D, 2=2D, 3=Both
                    engine3D: eng3DIdx + 1, // 1=GPU, 2=Vector
                    dir3D: dir3DIdx + 1,
                    dir2D: dir2DIdx + 1,
                    flow3D: flow3DIdx + 1,
                    palette: palIdx + 1,
                    compWidth: cw,
                    compHeight: ch,
                    fps: clampNum(fpsVal, 10, 120),
                    sampleRate: SAMPLE_RATE_VALS[srIdx] || 44100,
                    nFft: FFT_SIZE_VALS[fftIdx] || 4096,
                    specWidth: SPEC_WIDTH_VALS[swIdx] || 2048,
                    specFps: SPEC_FPS_VALS[sfIdx] || 60,
                    jsonFps: JSON_FPS_VALS[jfIdx] || 30,
                    timeSpan: clampNum(parseFloat(etSpan.text) || 4.0, 0.4, 30.0),
                    ridgeCount: clampNum(parseInt(etRidges.text, 10) || 36, 8, 90),
                    bins: clampNum(parseInt(etBins.text, 10) || 80, 24, 256),
                    fMin: clampNum(parseFloat(etFMin.text) || 30, 10, 4000),
                    fMax: clampNum(parseFloat(etFMax.text) || 14000, 500, 96000),
                    freqScale: FREQ_SCALE_KEYS[scaleIdx] || "hybrid",
                    tilt: parseFloat(etTilt.text),
                    minDb: parseFloat(etMinDb.text),
                    gamma: parseFloat(etGamma.text),
                    enableGlow: cbGlow.value,
                    occlusionFill: cbOcclusion.value,
                    showGrid: cbGrid.value,
                    importAudio: cbImportAudio.value,
                    pythonExe: getSetting("pythonPath", "python"),
                    ffmpegExe: getSetting("ffmpegPath", ""),
                    analyzerPath: getSetting("analyzerPath", "")
                };
                if (isNaN(opts.tilt)) opts.tilt = 3.2;
                if (isNaN(opts.minDb)) opts.minDb = -52;
                if (isNaN(opts.gamma)) opts.gamma = 1.65;

                if (isMetaFile) {
                    opts.existingMetaPath = inputText;
                } else {
                    opts.audioPath = inputText;
                }

                btnGenerate.enabled = false;
                var res = executeBuild(opts, function (msg) {
                    lblStatus.text = msg;
                    try {
                        if (typeof pal.update === "function") {
                            pal.update();
                        } else if (pal.window && typeof pal.window.update === "function") {
                            pal.window.update();
                        }
                    } catch (uiErr) {}
                });
                btnGenerate.enabled = true;

                if (res && res.meta && res.meta.metaJson) {
                    var srInfo = (res.meta.sampleRate ? (Math.round(res.meta.sampleRate / 100) / 10 + "kHz") : "")
                        + (res.meta.nFft ? (" / FFT " + res.meta.nFft) : "")
                        + (res.meta.specFps ? (" / 2D " + Number(res.meta.specFps).toFixed(1) + "Hz") : "");
                    lblSourceHint.text = "完成 (" + (res.meta.elapsedSec || "0") + "s | " + srInfo + ")";
                }
            } catch (err) {
                btnGenerate.enabled = true;
                lblStatus.text = "发生错误：" + err.message;
                alert("生成失败：\n" + err.message + (err.line ? ("\n(Line " + err.line + ")") : ""), SCRIPT_NAME);
            }
        };

        pal.layout.layout(true);
        pal.onResizing = pal.onResize = function () {
            this.layout.resize();
        };

        if (pal instanceof Window) {
            pal.center();
            pal.show();
        }
        return pal;
    }

    buildUI(thisObj);
})(this);
