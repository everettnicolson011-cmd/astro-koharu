# lhrita 日记

[网站](https://diary.lhrita.de5.net/) · [RSS 订阅](https://diary.lhrita.de5.net/rss/) · [歌单](https://diary.lhrita.de5.net/music/)

lhrita（凌寒）的日记、阅读笔记和创作记录。站点使用小春主题，支持简体中文、英语、日语和韩语。

## 本地运行

使用 Node 22.20 或更高的 22.x 版本及 pnpm 10.28.2。运行 `pnpm install --frozen-lockfile`、`pnpm dev`。正式构建使用 `pnpm build`，Cloudflare Pages 输出目录为 `dist`。运行 `pnpm check`、`pnpm test`、`pnpm test:editor` 和 `pnpm test:journal` 验证。

公开文章沿用 `src/content/blog/` 的 Markdown 结构。首页精选分类由 `config/site.yaml` 管理，译名在 `config/i18n-content.yaml`。RSS HTML 页面是 `/rss/`，阅读器使用 `/rss.xml` 或各语言前缀的 XML 地址。

## 正式后台

- 发布时由 Git 集成构建整个 Pages 项目。仓库根目录的 `functions/` 是认证边界，部署需要同时编译 Functions 和静态文件。为生产环境添加 D1 绑定 `JOURNAL_DB`，在空库应用 `migrations/0001_journal.sql`。
- Cloudflare Access 自托管应用如已开通，仅覆盖正式域名的 `/admin` 和 `/admin/*`，允许唯一管理员。后台独立校验 `ACCESS_TEAM`、`ACCESS_AUD` 与 `OWNER_EMAIL` 对应的应用令牌。无 Access 时使用 `OWNER_KEY_SHA256` Secret，保存随机高强度密钥的 SHA-256 十六进制值。已有生产 Secret ADMIN_KEY_SHA256 时可沿用原写作室密钥，OWNER_KEY_SHA256 仅用于显式覆盖。两组配置择一启用，预览和备用域名的管理路由直接关闭。
- `JOURNAL_GITHUB_TOKEN` 使用仅限本仓库且具有 Contents 读写权限的细粒度令牌，保存为生产 Pages Secret。写入路径由服务端生成，仅会更新 `src/content/blog/journal/` 与该文章的 `public/img/journal/` 目录。Git 更新后由 Pages 的 main 分支构建。写作室读取本次服务的发布清单来确认上线或撤回，待确认的文章不能设为私密或移入回收站。Git 响应中断时可重试并核对先前提交。已公开的内容可能留在 Git 历史或其他人的副本中。
- 私密正文、草稿、历史、未发布图片存于 D1。JSON 备份按需下载并加密保管，并可在同结构空库恢复。在线恢复会核对 GitHub 和正式构建中的已发布文章，公开记录一致才会写入。恢复草稿保留备份中的正文，已发布版本以当前公开部署为准。超过在线备份容量时，用 D1 的 SQL 导出与导入，排除登录会话、登录尝试和临时恢复记录。待发布或撤回的文章应先完成核对。SQL 恢复需要先核对 GitHub 与当前部署的公开记录。
- 正式环境将 Pages Functions 超限行为设置为 Fail closed，避免规则跳过。先运行 Astro 构建再编译 Functions。Pages 构建给静态文件使用独立的内部路径，外部网址保持固定，避免撤回后命中上一版的静态缓存。管理路由和可变公开内容使用 `no-store`，内部路径、pages.dev 和部署别名返回 404。历史部署沿用各自的配置，切换前须核实旧别名。回滚使用不包含已撤回内容的部署。保留 Pages 的 Cloudflare Web Analytics 设置。

[图片署名与许可](https://diary.lhrita.de5.net/image-credits.txt) · [小春主题源码与使用文档](https://github.com/cosZone/astro-koharu) · [Shoka](https://github.com/amehime/hexo-theme-shoka)
