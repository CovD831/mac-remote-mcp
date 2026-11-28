# Mac Remote MCP

专为 **Gemini 网页版 / 手机端（Custom Apps / Developer Mode）** 设计的轻量级 macOS 原生菜单栏控制应用与 MCP 服务端。

支持 **Streamable HTTP**、完整 **OAuth 2.1（PKCE S256 + RFC 9728 / RFC 8414 / RFC 7591 动态客户端注册）**，以及三档本地审批模式（`strict` / `auto` / `turbo` + 紧急暂停）。

---

## 1. 一键部署（人手操作或直接交给 AI 执行）

只需在项目目录执行一条命令（或直接双击 `Mac Remote MCP 一键部署.command`）：

```bash
npm run setup
```

`npm run setup` 会自动完成全部构建与启动：
1. 自动检查环境并补装缺失的 `ngrok`（通过 Homebrew）。
2. 自动安装依赖、编译原生 Swift 辅助工具 (`mac-gui-helper`)、TypeScript 服务端与纯原生 SwiftUI 应用 **`Mac Remote MCP.app`**。
3. 自动启动后台服务，并直接打开 **`Mac Remote MCP.app`**（默认常驻在 Mac 右上角状态栏，不占浏览器标签页、极低内存占用）。

---

## 2. 在 `Mac Remote MCP.app` 中按顺序完成配置

首次启动应用会自动弹出原生毛玻璃配置窗口，按以下 **1 → 2 → 3 → 4** 顺序点按即可（无需切回终端）：

1. **配置公网域名隧道（三选一）**：在 **ngrok 固定域名（推荐）**、**Cloudflare Tunnel**、**Tailscale Funnel** 中任选其一，填写域名（Tailscale 支持自动探测 `*.ts.net`）后点击 **保存并启动隧道**。
2. **接入 Gemini 网页版并完成 OAuth 授权**：点击 **打开 Gemini 并启动悬浮助手**，自动复制 MCP URL、打开 `https://gemini.google.com/devmode` 并在右上角弹出毛玻璃悬浮复制条；在授权页粘贴口令点击 **允许并连接**。
3. **授予 macOS 系统权限（截图与键鼠操控按需开启）**：点击 **立即授权** 直接触发系统原生辅助功能 / 屏幕录制授权，开启后应用自动侦测变绿。
4. **开启开机自启并收起至状态栏**：拨动开关开启 `LaunchAgent` 开机自启，点击 **完成并收起至右上角状态栏**。之后日常切换 `Strict / Auto / Turbo`、紧急暂停、复制 URL 均在右上角状态栏小面板 1 秒完成。

---

## 3. 安全边界

- **远程入口 (`127.0.0.1:3847`)**：通过公网隧道暴露 `/mcp` 与 OAuth 2.1 端点，所有请求必须携带有效 `Bearer` Token。
- **本地控制接口 (`127.0.0.1:3848`)**：仅监听本机回环并校验 `Host`/`Origin`，仅供 `Mac Remote MCP.app` 与本机 CLI 调用，**远程 Gemini 没有任何工具可修改审批模式或关闭护栏**。
- **三档审批模式**：
  - `strict`：仅只读探测免弹窗；写入、截图、Shell、AppleScript、GUI 均弹窗确认。
  - `auto`（默认）：只读、截图、`allowedRoots` 内读写、安全只读命令自动放行；高危操作弹窗确认。
  - `turbo`：免弹窗全自动执行；**仍硬性拦截** `~/.ssh`、`~/.aws`、`~/.gnupg`、钥匙串、`~/.gemini`、本服务 `data/` 目录及灾难命令。
  - `paused`：一键暂停后拒绝一切远程工具执行。

---

## 4. 常用命令

```bash
npm run setup              # 一键构建服务端与 Mac Remote MCP.app 并启动
npm run build:app          # 仅重新编译 Mac Remote MCP.app
npm run mode -- turbo      # 命令行切换模式 (strict|auto|turbo|pause|resume|status|revoke)
npm run service:restart    # 重启 LaunchAgents 后台服务
npm run service:uninstall  # 卸载开机后台自启
npm test                   # 运行端到端测试
```
