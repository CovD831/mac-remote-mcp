# Mac Remote MCP

让 Gemini 网页版 / 手机端用上你 Mac 上的文件和软件。

装好之后，在手机或任何一台电脑上打开 Gemini，就能让它读你 Mac 上的文件、跑命令、截屏、点按钮。不用守在电脑前，也不用自己折腾配置。

## 界面预览

| 4 步顺序配置向导 | 安全策略与白名单 |
| :---: | :---: |
| ![配置向导](docs/screenshots/01-setup-wizard.png) | ![安全策略](docs/screenshots/02-security-policy.png) |

| 右上角状态栏小窗 | Gemini 悬浮接入助手（用完自动关闭） |
| :---: | :---: |
| ![状态栏小窗](docs/screenshots/03-menubar-popover.png) | ![悬浮接入助手](docs/screenshots/04-floating-hud.png) |

## 怎么用

就三步：

**1. 一条命令部署**

```bash
git clone https://github.com/CovD831/mac-remote-mcp.git
cd mac-remote-mcp
npm run setup
```

缺的东西脚本会自己补（比如 ngrok、依赖），编译完会自动打开 App。懒得敲命令的话，双击 `Mac Remote MCP 一键部署.command` 也一样。

需要：macOS、Node.js 20+（没有会自动装）、`xcode-select --install`。

**2. 在 App 里点完四步**

App 第一次打开就是配置向导，照着顺序点，不用碰终端：

1. 选一个隧道（ngrok / Cloudflare / Tailscale），填域名，保存
2. 点一下打开 Gemini，粘贴口令，点允许
3. 给 App 授一下系统权限（截图、键鼠，按需开）
4. 开开机自启，收起——之后它就常驻右上角状态栏了

**3. 回到 Gemini，开始使唤它**

连上之后 Gemini 多了 24 个工具：读写和搜索文件、跑 Shell 和 AppleScript、截屏、看窗口、模拟点击、发通知、读写剪贴板等等。直接用说话的方式交代任务就行。

## 两种用法

**1. 网页端当入口，在外面使唤家里的 Mac**

在手机或任何电脑上打开 Gemini 网页版交代任务，任务排进本地队列，Mac 自己领活、执行、交结果。人不在电脑前，也能改本地文件、跑本地命令。

**2. 本地 Antigravity 当入口，借网页端的 Gemini 干活**

在本地 Antigravity 里写好任务，配套的 skill 会把它委派给网页版 Gemini：网页端负责想和写，本地负责执行落地。装法一条命令：`npm run install:skill`。

两种用法靠两样东西打通：

- **Gmail 唤醒**：配上 Gmail 应用专用密码，本地有新任务时自动发一封触发邮件，把网页端的会话唤起来接活，不用手动去戳
- **Google Drive 中转**：任务和结果可以经 Google 文档 / 云盘流转，大文件走云盘传，也顺带是一份备份

另外还有：项目上下文和交接记录能存下来，换个会话也能续上次的进度；Mac 上的图片、文件能生成临时链接发给 Gemini 看，看完自动过期。

## 安全这块

人不在电脑前，最怕 AI 乱动。控制权都在本地 App 手里，远程改不了：

- **strict**：写文件、跑命令、截屏、点按钮，每一步都先弹窗问你
- **auto**（默认）：看文件、截图这类只读操作直接放行；要动真格的才弹窗
- **turbo**：全自动不弹窗。但 `~/.ssh`、钥匙串这类地方永远禁区，什么模式都碰不了
- 随时可以在状态栏小窗里一键暂停，暂停后远程什么都干不了

远程连接走 OAuth 2.1 授权，本地服务只监听本机，靠隧道（ngrok / Cloudflare / Tailscale）转发出去。

## 常用命令

```bash
npm run setup              # 一键部署
npm run update             # 更新到最新版
npm run mode -- turbo      # 切模式：strict | auto | turbo | pause | resume
npm run service:restart    # 重启后台服务
npm run service:uninstall  # 卸载开机自启
npm test                   # 跑测试
```

有问题欢迎提 Issue。
