# NOTICE

## 灵感来源

「养鱼」的玩法设计——常驻的鱼会话、生物钟（作息窗口 / 随机醒来 / 有时不想看）、两本日记、
分享的"闸门"思路、你不理它它就安静下来、被冷落时的心情——借鉴自 DSH 社区的 B 站版插件：

- [Alterssss/dsh-bili-whale](https://github.com/Alterssss/dsh-bili-whale)（MIT）
- [Alterssss/dsh-bili-scroll](https://github.com/Alterssss/dsh-bili-scroll)（MIT）

本仓库是针对**抖音 / TikTok** 的**独立实现**：平台适配、浏览器驱动、请求保护、设置页和测试都是为这两个平台重新写的，
没有复制上述仓库的源代码。如果你想看 B 站版，请去原仓库，并给原作者点个 star。

## 第三方组件

- [`playwright-core`](https://github.com/microsoft/playwright)（Apache-2.0）：驱动你本机已安装的 Chrome / Edge。本插件不分发浏览器。
- 运行在 [DeepSeek Harness](https://github.com/deepseek-ai) 之上，使用它公开的插件接口（cordis 插件 / 智能体预设 / 设置页 slot）。

## 商标与免责

"抖音""Douyin""TikTok" 是各自权利人的商标。本项目与字节跳动 / 抖音 / TikTok 以及 DeepSeek 均无隶属或背书关系。
使用本插件对这两个平台做自动化，可能违反其用户协议；风险（包括账号被限流或封禁）由使用者自行承担。

## 与 dsh-bili-whale 并存

本插件可以和 dsh-bili-whale 装在同一个 DSH 里：在设置里并进它的「养鱼」页，并**只读**它的配置文件（`bili-whale.config.json`）
和人设文件（`~/.bili-ai/persona.md`）来共用人设 / 口味 / 作息。除此之外两边互不依赖，也不修改对方的任何文件。

