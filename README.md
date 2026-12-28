# ATRI -My Dear Moments- · 有道词典笔 X6 Pro 移植版

将 Steam 视觉小说 **ATRI -My Dear Moments-** 移植到网易有道词典笔 X6 Pro（RK3562，Falcon/QuickJS + 原生 C 引擎，逻辑画布 `960×266`，左侧 DRM/KMS 画面 `472×266`）的离线可游玩小程序（`v1.4.0`）。

> **版权说明**：本仓库仅包含移植工程代码、原生渲染/音频引擎与资源构建脚本，**不包含任何游戏本体素材**（立绘、背景、CG、语音、BGM、SE、视频、剧本）。使用前需自行从正版 Steam 游戏目录提取并构建 `dist_assets/full/`。

## 功能特性

- 完整支持全部 **34 章**（`b999`、`b101`～`b701`）、12,173 句简体中文对话、3 处分支选项及 3 段过场影片（OP / 序章动画 / ED）。
- 原生 C 引擎 `libjsapi_atri.so`（零 `libstdc++` 依赖）：
  - 直接驱动 Linux DRM/KMS 平面（双缓冲，270° 旋转输出至 X6 Pro 竖屏面板）
  - 独立音频混音线程（`stb_vorbis` + `libopus` + `libasound`，支持扬声器与蓝牙 A2DP 路由）
  - 图层混合、遮罩裁剪（`clip`/`link`）、模糊/灰度/Gamma 滤镜、`overcolor`、旋转与多图层关键帧动画
  - 影片播放通过 `gst-launch-1.0` 调用 `mppvideodec + kmssink` 硬件解码
- 复刻原版风格的标题界面、存读档、履历、自动/快进、章节选择与系统设置。

## 目录结构

```text
├── src/                    # Falcon / Vue 2 前端页面与剧本引擎
│   ├── app.js              # 应用入口（视口 960）
│   ├── pages/index/        # 主界面（标题 / 对话 / 分支 / 设置 / 存读档 / 章节）
│   └── services/           # 剧本驱动、native 封装、存档持久化
├── native/
│   ├── csrc/               # libjsapi_atri.so 源码（KMS / 图形合成 / 音频 / JSAPI）
│   ├── iot-miniapp-sdk/    # QuickJS / Falcon 头文件
│   ├── build.ps1           # Zig 交叉编译脚本（aarch64-linux-gnu.2.17）
│   └── check_elf.py        # ELF 导出符号与动态库依赖检查
├── libs/                   # 编译产物 libjsapi_atri.so 及各平台目录镜像
├── tools/
│   ├── build_all_chapters.js  # 全 34 章脚本与资源构建器
│   ├── pbd_parse.js        # PBD 解析器
│   ├── png_util.js         # PNG 工具
│   ├── psb_parse.js        # PSB 解析器
│   ├── amv_dec/            # AMV 动画解码工具
│   └── cam_server/         # 手机摄像头实时对照调试服务（不含本地证书）
└── package.json            # Falcon 小程序配置（appid: 8002026122600001）
```

## 机型兼容性

| 机型 | 分辨率 | 状态 | 说明 |
|---|---|---|---|
| **X6 Pro** (`YDPX6-2`) | `960×266` | ✅ 真机实测可玩 | 当前所有 KMS 偏移与 `plane_id=76` 基于该机型校准 |
| **X7** (`YDPX7-1`) | `960×266` | 🟡 VM 验证通过 | 同为 RK3562 / Buildroot 2021.11 / glibc 2.36，`libjsapi_atri.so` 成功加载、标题与触控推进正常；真机 KMS `plane_id` 与 MPP 播放待实机复核 |
| **X7 Pro** (`YDPX7-2`) | `936×280` | 🟠 VM 部分通过 | 可安装启动并加载 `.so`，但按 `960` 等比缩放后底部有约 `21 px` 空白，真机需重配 `atri_kms.h` 偏移与尺寸 |

> 注：QEMU 虚拟机使用 `bochs-drm` 单平面且无 Rockchip MPP 硬件，左侧画面在 VM 内固定黑屏。

## 构建说明

1. **编译原生库**（需自行准备 Zig 交叉编译器及目标设备的 `native/stubs-aarch64/` 桩库）：
   ```powershell
   powershell -ExecutionPolicy Bypass -File native/build.ps1
   ```
2. **打包小程序**（使用锁定版本的 Node 18 与 `aiot-vue-cli`）：
   ```powershell
   node <aiot-vue-cli>/src/cli.js -q -p
   ```
3. **部署资源与安装**：
   - 将构建出的 `dist_assets/full/` 推送至设备 `/userdisk/atri/`
   - 安装生成的 `.amr`：`miniapp_cli install /tmp/<app>.amr`

## 许可证

请参阅仓库中的 [LICENSE](LICENSE) 文件。
