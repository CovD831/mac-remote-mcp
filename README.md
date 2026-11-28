# Mac Remote MCP

**让 Gemini 网页版 / 手机端直接操控你的 Mac。**

专为 **Gemini（Custom Apps / Developer Mode）** 设计的轻量级 macOS 远程控制 MCP 服务：一条命令完成部署，原生菜单栏 App 完成全部配置，之后你就可以在任何设备上打开 Gemini，让它读文件、跑命令、截屏、操作 GUI——就像坐在 Mac 前一样。

> A lightweight MCP server that connects Gemini Web / Mobile to your Mac — Streamable HTTP, full OAuth 2.1, a native menu-bar app, and a three-level local approval system so a remote AI never acts without your rules.

---

## 为什么做这个

Gemini 网页版和手机端本身很强，但它碰不到你本地的 Mac：文件在本地、软件在本地、正在跑的工作也在本地。

Mac Remote MCP 把这层打通，而且把**控制权留在本地**：

- 远程入口必须经过 OAuth 2.1 授权，所有请求都要带有效 Token
- 能执行什么，由**本地**的三档审批模式决定，远程端改不了
- 一键紧急暂停，随时切断一切远程工具执行

## 功能一览

- **一键部署**：`npm run setup` 自动检查环境、补装依赖、编译原生组件并启动 App（也可双击 `Mac Remote MCP 一键部署.command`）
- **原生菜单栏 App**：纯 SwiftUI 编写，常驻右上角状态栏，极低内存占用，不占浏览器标签页；配置、切换模式、复制 MCP URL 都在小面板里完成
- **标准 MCP 协议**：Streamable HTTP 传输，兼容 MCP 客户端规范
- **完整 OAuth 2.1**：PKCE S256 + RFC 9728 / RFC 8414 / RFC 7591 动态客户端注册，与 Gemini Developer Mode 的接入方式对齐
- **三种公网隧道任选**：ngrok 固定域名（推荐）、Cloudflare Tunnel、Tailscale Funnel
- **三档本地审批**：`strict` / `auto` / `turbo` + 紧急暂停（见下方安全边界）
- **开机自启**：LaunchAgent 托管后台服务，重启 Mac 后自动恢复

## 提供的工具（17 个）

连接后，Gemini 可以调用以下工具：

| 类别 | 工具 |
| --- | --- |
| 文件 | `list_directory`、`read_file`、`write_file`、`edit_file`、`file_ops`、`search_files` |
| 系统 | `system_info`、`run_shell`、`run_applescript`、`open_application`、`send_notification`、`clipboard` |
| GUI | `take_screenshot`、`list_windows`、`get_ui_elements`、`gui_action` |
| 策略 | `get_policy_status`（只读查看当前审批模式；远程端无法修改） |

## 快速开始

### 环境要求

- macOS（Apple Silicon / Intel 均可）
- Node.js ≥ 20（缺失时部署脚本会尝试通过 Homebrew 自动安装）
- Xcode Command Line Tools（提供 Swift 编译器）：`xcode-select --install`
- 一个公网隧道：ngrok 账号（固定域名）、Cloudflare Tunnel 或 Tailscale 三选一

### 1. 一键部署

```bash
git clone https://github.com/CovD831/mac-remote-mcp.git
cd mac-remote-mcp
npm run setup
```

部署脚本会自动完成：环境检查 → 安装依赖 → 编译原生 Swift 辅助工具与 `Mac Remote MCP.app` → 启动后台服务并打开 App。

### 2. 在 App 里按顺序完成四步配置

首次启动会自动弹出配置窗口，按 1 → 2 → 3 → 4 点完即可，全程不用回终端：

1. **配置公网域名隧道**：三选一，填入域名后点「保存并启动隧道」（Tailscale 可自动探测 `*.ts.net` 域名）
2. **接入 Gemini 并完成 OAuth 授权**：点「打开 Gemini 并启动悬浮助手」，App 会自动复制 MCP URL 并打开 `gemini.google.com/devmode`；在授权页粘贴口令，点「允许并连接」
3. **授予 macOS 系统权限**：点「立即授权」触发系统原生授权（截图与键鼠操控按需开启），授权后 App 自动侦测变绿
4. **开启开机自启并收起至状态栏**：打开 LaunchAgent 开关，点「完成并收起至右上角状态栏」

之后日常的模式切换、紧急暂停、复制 URL，都在状态栏小面板里 1 秒完成。

<!-- 截图待补充：docs/screenshots/（菜单栏面板 / 配置窗口 / Gemini 连接成功） -->

## 安全边界

这是本项目的核心设计，请务必了解：

- **远程入口（`127.0.0.1:3847`）**：通过公网隧道暴露 `/mcp` 与 OAuth 2.1 端点，所有请求必须携带有效 Bearer Token
- **本地控制接口（`127.0.0.1:3848`）**：仅监听本机回环并校验 `Host` / `Origin`，只供本地 App 与 CLI 使用；**远程 Gemini 没有任何工具可以修改审批模式或关闭护栏**
- **三档审批模式**：
  - `strict`：仅只读探测免弹窗；写入、截图、Shell、AppleScript、GUI 操作均弹窗确认
  - `auto`（默认）：只读、截图、`allowedRoots` 内读写、安全只读命令自动放行；高危操作弹窗确认
  - `turbo`：免弹窗全自动执行；**仍硬性拦截** `~/.ssh`、`~/.aws`、`~/.gnupg`、钥匙串、`~/.gemini`、本服务 `data/` 目录及灾难性命令
  - `paused`：紧急暂停后拒绝一切远程工具执行

## 常用命令

```bash
npm run setup              # 一键构建服务端与 Mac Remote MCP.app 并启动
npm run build:app          # 仅重新编译 Mac Remote MCP.app
npm run mode -- turbo      # 命令行切换模式 (strict|auto|turbo|pause|resume|status|revoke)
npm run service:restart    # 重启 LaunchAgents 后台服务
npm run service:uninstall  # 卸载开机后台自启
npm test                   # 运行端到端测试
```

## 项目结构

```text
src/            MCP 服务端（TypeScript）：OAuth 2.1、审批策略、工具实现
  tools/        filesystem / shell / macos / gui 四组工具
native/         原生 Swift：菜单栏 App 与 GUI 辅助工具
scripts/        一键部署、隧道、LaunchAgent 安装/卸载脚本
tests/          端到端测试
```

## 反馈

欢迎提 Issue 或 PR：使用问题、隧道配置踩坑、新工具想法都可以。
