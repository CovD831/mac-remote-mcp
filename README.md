# Mac Remote MCP

把 Mac 本地控制、跨端异步协作与 Antigravity 2.0 伴生扩展收口在同一个原生 macOS App 中。

- **Gemini Web / 手机端远程操控 Mac**：通过 OAuth 2.1 + ngrok / Cloudflare / Tailscale 隧道连入本机 `17` 个原生工具，在外也能读写白名单文件、跑命令、截屏、查窗口、模拟点击与发通知。
- **Antigravity 2.0 伴生扩展与外脑子代理**：一键安装本地 stdio 插件 `mac-remote-companion`（`9` 个工具，接入 Magpie / OpenAI / Anthropic / Gemini / Codex CLI 沙盒多轮执行与 Gemini Web 异步派单），并在 Antigravity 输入框工具栏 `.agy-composer-footer` 注入 **`v4` Apple 磨砂实时栏**——毫秒级跟随会话切换显示上下文与速度环、外脑路由切换和快捷派单。

## 界面预览

| 4 步顺序配置向导 | 安全策略与白名单 |
| :---: | :---: |
| ![配置向导](docs/screenshots/01-setup-wizard.png) | ![安全策略](docs/screenshots/02-security-policy.png) |

| 右上角状态栏小窗 | Gemini 悬浮接入助手（用完自动关闭） |
| :---: | :---: |
| ![状态栏小窗](docs/screenshots/03-menubar-popover.png) | ![悬浮接入助手](docs/screenshots/04-floating-hud.png) |

> 原生桌面端 `/Applications/Mac Remote MCP.app` 采用模块化 SwiftUI 4 页签设计（**连接** / **协作** / **扩展** / **安全**），API Key 与 SMTP 授权码全部存入 macOS Keychain，本地 `3848` 纯 JSON 管理接口受启动随机 `X-Admin-Token` 与 Origin/Host 双校验保护。

## 怎么用

**1. 一条命令部署**

```bash
git clone https://github.com/CovD831/mac-remote-mcp.git
cd mac-remote-mcp
npm run setup
```

缺少的依赖（ngrok、npm 包、原生二进制与 `/Applications/Mac Remote MCP.app`）由脚本自动安装编译并打开 App；也可以直接双击 `Mac Remote MCP 一键部署.command`。

环境要求：macOS 13+、Node.js **22.13+**（推荐，内置 `node:sqlite` 支持 Antigravity 实时会话遥测；Node 20+ 亦可运行基本服务）、`xcode-select --install`。

**2. 在 App 内完成配置**

1. **连接**：选定隧道（ngrok / Cloudflare / Tailscale）→ 一键接入 Gemini → 检查辅助功能与屏幕录制权限 → 开机自启。
2. **协作**：配置项目上下文交接与网页版异步队列（单全局 `[MCP-QUEUE]` 邮件即时唤醒 + Google Drive 双通道 + 秒级一键领任务）。
3. **扩展**：一键安装 `mac-remote-companion` 本地伴生插件，配置 Magpie / OpenAI / Anthropic / Gemini / Codex CLI 外脑路由，启用 `v4` Antigravity 输入框增强与本地用量热力图。
4. **安全**：管理读写目录白名单、工具分组开关、OAuth 凭证撤销与实时审计日志。

## 安全底座

控制权完全留在本机原生 App，远程工具不可自我放宽权限或绕过审批：

- **strict**：写文件、跑命令、截屏、键鼠操作均先本机弹窗确认
- **auto**（默认）：只读与安全检查自动放行，修改与执行弹窗审批
- **turbo**：全自动放行，但 `.ssh`、钥匙串、环境凭证与高危破坏性命令永久拦截
- 菜单栏状态小窗支持一键全局暂停；所有第三方 API Key 与 SMTP 密码仅存于 macOS Keychain

## 常用命令

```bash
npm run setup              # 一键编译、装服务并打开 Mac Remote MCP.app
npm run update             # 同步更新代码、重新编译并重启 LaunchAgent
npm run install:plugin     # 安装/同步 Antigravity 本地伴生插件 (mac-remote-companion)
npm run mode -- turbo      # 切模式：strict | auto | turbo | pause | resume
npm run service:restart    # 重启后台 LaunchAgent 服务
npm run service:uninstall  # 卸载开机自启
npm test                   # 编译 TypeScript 并运行全部自动化测试
```

有问题欢迎提 Issue。
