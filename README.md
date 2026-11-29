# hyw-zero.github.io

NEMO 的个人博客，记录编程、Linux、Python、C++、前端与数字IC 相关的学习笔记。基于 **Hexo + NexT** 构建，部署在 GitHub Pages。

- 线上地址：<https://hyw-zero.github.io/>
- 源码分支：`hexo`（当前分支）
- 部署分支：`master`（由 `hexo deploy` 自动生成，请勿直接修改）

## 技术栈

| 组件 | 说明 |
| --- | --- |
| [Hexo](https://hexo.io/) 8.1.2 | 静态博客生成器 |
| [NexT](https://theme-next.js.org/) 8.29.1 | 主题（Gemini 布局 + 自定义深色样式） |
| hexo-renderer-marked | Markdown 渲染，开启原生图片懒加载 |
| sharp | 构建期图片压缩与 WebP 转换 |
| hexo-deployer-git | 通过 SSH 推送到 GitHub Pages |

## 主要特性

- 深色主题、中文排版与响应式布局，移动端重新适配
- 桌面端加宽内容区，文章正文更宽；首页摘要图片限高，单屏可见更多文章
- 文章图片自动生成 640px / 800px / 原宽三档 WebP，支持 `srcset` 按屏幕取图
- 原图完整保留，点击图片仍可通过 Fancybox 查看原画质
- 背景图使用 59KB 的 WebP，首屏更轻
- 字体与图标本地化：Lato / Roboto Slab / JetBrains Mono 自托管，Font Awesome 在构建时裁剪为实际使用的图标
- Live2D 看板娘（组件与 6 个模型均本地加载，不依赖 CDN）、点击爱心、NEMO FM（APlayer + Meting 在线音乐）
- 本地搜索、字数统计、阅读时长、文章目录、相关文章
- PDF 阅读目录：把文件放进 `source/pdf/`，构建时自动生成目录和在线预览页；目录页带密码门禁
- 文章级密码门禁：front-matter 设置 `encryption: true` 才加密，默认 `false`；与 PDF 图书馆共用页脚「总访问量」当前数字
- 文章级版权声明与「本文结束」签名

## 目录结构

```text
.
├─ _config.yml               # Hexo 站点配置、图片优化配置
├─ _config.next.yml          # NexT 主题配置（菜单、头像、代码块等）
├─ package.json              # 依赖与 npm 脚本
├─ scripts/
│  ├─ fontawesome-subset.js # 构建期 Font Awesome 图标子集
│  ├─ image-optimizer.js     # 构建期图片优化脚本
│  ├─ pdf-library.js         # PDF 目录与在线阅读页生成器
│  └─ lib/format.js          # 构建脚本共用工具
├─ source/
│  ├─ _posts/                # 文章（一篇 .md 对应一个同名资源目录）
│  ├─ _data/
│  │  ├─ styles.styl         # 自定义样式（深色主题、布局、移动端）
│  │  ├─ variables.styl      # 字体等 Stylus 变量
│  │  ├─ languages.yml       # 菜单等文案的翻译覆盖
│  │  ├─ body-end.njk        # 页面底部注入：Live2D、爱心、音乐播放器
│  │  └─ post-body-end.njk   # 文章底部注入：版权声明
│  ├─ pdf/                   # PDF 文件（支持子目录，构建时自动生成目录）
│  ├─ images/                # 站点图片：背景、微信/支付宝收款码等
│  ├─ uploads/               # 文章中引用的公共图片
│  ├─ lib/aplayer/           # 自托管 APlayer 样式与脚本
│  ├─ js/                    # 自定义脚本（含 nemo-player.js 音乐播放器）
│  └─ fonts/                 # 自托管字体（Lato、Roboto Slab、JetBrains Mono）
├─ public/                   # 生成结果（已忽略，不提交）
└─ .image-cache/             # WebP 缓存（已忽略，可安全删除）
```

## 环境要求

- Node.js **>= 20.19.0**（见 `package.json` 的 `engines`）
- npm 与 Git
- 部署需要本机已配置可访问 GitHub 的 SSH Key

## 快速开始

换电脑后重新拉取博客源码：

```bash
git clone -b hexo https://github.com/hyw-zero/hyw-zero.github.io.git
cd hyw-zero.github.io
npm install
```

> `npm install` 会安装开发依赖 `sharp`、`subset-font` 与 Font Awesome，用于构建期图片优化和图标裁剪。若使用 `--omit=dev`，这两个优化脚本会自动跳过，站点仍可正常生成，只是图片不会转换、图标回退到主题默认 CDN。

启动本地预览：

```bash
npx hexo server
# 或 npm run server
```

打开 <http://localhost:4000> 即可。

> 注意：`hexo server` 在内存中渲染页面，看不到图片优化后的 `srcset`。需要验证优化效果时，先 `npx hexo generate`，再运行 `npx hexo server --static`，访问的是 `public/` 中的真实产物。

## 写文章

新建文章：

```bash
npx hexo new post "文章标题"
```

站点开启了 `post_asset_folder: true`，会同时创建 `source/_posts/文章标题/` 目录。图片有两种放置方式：

1. **公共图片**：放到 `source/uploads/`，文中用绝对路径引用：

   ```markdown
   ![](/uploads/amba/amba-bus-3-axi/img-01.png)
   ```

2. **文章专属图片**：放到同名资源目录，使用 `asset_img` 标签：

   ```markdown
   {% asset_img github1.png %}
   ```

文章头部示例：

```yaml
---
title: 'AMBA总线（3）—— AXI协议'
date: 2023-05-04 21:27:00
categories:
  - AMBA
tags:
  - AMBA
  - AXI
---
```

## 图片优化

`scripts/image-optimizer.js` 会在 `hexo generate` 结束时自动执行：

1. 扫描 `public/` 下的 PNG / JPG / GIF（跳过 `images/`、头像、过小图片）；
2. 在每张原图旁生成 `<名称>-w640.webp`、`<名称>-w800.webp`、`<名称>-w1280.webp`（GIF 转为动态 WebP）；
3. 重写 HTML 中的 `<img>`：

```html
<img
  src="/uploads/demo/img-01-w1280.webp"
  srcset="/uploads/demo/img-01-w640.webp 640w, /uploads/demo/img-01-w800.webp 800w, /uploads/demo/img-01-w1280.webp 1280w"
  sizes="(max-width: 767px) calc(100vw - 65px), ..., 780px"
  data-src="/uploads/demo/img-01.png"
  width="1397" height="425"
  loading="lazy" decoding="async">
```

- **原图不会被修改或删除**；`data-src` 让 Fancybox 放大时加载原图。
- 若 WebP 体积没有比原图小 5% 以上，则回退使用原图，避免「越压越大」。
- 未被最终 `srcset` 引用的变体会在构建时清理。
- 缺少 `alt` 的图片会自动补全可读描述：优先使用文件名，`img-01` 这类无意义名称则使用「文章配图 N」，避免无障碍与 SEO 审计失败。
- 生成结果缓存于 `.image-cache/`，`hexo clean` 后重建通常只需十几秒；首次无缓存构建需要几分钟。

相关配置位于 `_config.yml`：

```yaml
image_optimizer:
  enable: true
  widths: [640, 800, 1280]  # 生成的宽度档位
  quality: 82          # WebP 质量（静态图）
  gif_quality: 60      # WebP 质量（动态 GIF）
  min_width: 300       # 小于该宽度不处理
  min_bytes: 8192      # 小于该体积不处理
  concurrency: 4       # 并行编码数量
```

想强制重新编码图片时，删除 `.image-cache/` 后重新生成即可。

## PDF 阅读目录

把 PDF 文件放进 `source/pdf/`（支持中文文件名和子目录），重新生成后会自动上线：

- 目录页：`/pdf/`，按文件名排序，显示所在目录与文件大小
- 阅读页：`/pdf/viewer/?file=...`，使用浏览器内置 PDF 阅读器，支持翻页、缩放、下载
- 顶部菜单「图书」由 `_config.next.yml` 的 `menu.pdf` 控制

```bash
# 放好文件后
npx hexo clean
npx hexo generate
npx hexo deploy
```

目录结构示例：

```text
source/pdf/
├─ 操作系统讲义.pdf        ->  /pdf/操作系统讲义.pdf
└─ 课件/
   └─ 编译原理.pdf         ->  /pdf/课件/编译原理.pdf
```

> PDF 目录在构建时扫描生成，新增或删除文件后需要重新 `hexo generate`。
> 桌面浏览器可直接内嵌预览；部分手机浏览器（如 Android Chrome）不支持内嵌 PDF，会转为下载，阅读页仍保留「下载 / 新窗口打开」入口。

配置位于 `_config.yml`：

```yaml
pdf_library:
  enable: true
  dir: pdf
  title: PDF 阅读
  description: 课程讲义、技术手册与学习笔记，支持在线预览和下载。
```

## 文章加密

只有显式写入 `encryption: true` 才会加密；未写或写 `encryption: false` 的文章保持公开，这是默认行为。

在文章的 front matter 中加入 `encryption: true`：

```yaml
---
title: 私人笔记
date: 2026-11-17 10:00:00
tags:
  - 笔记
encryption: true
---
```

生成后正文会从页面源码中移出并编码为 payload；打开文章页时，输入页脚「总访问量」当前显示的数字即可在浏览器中解锁。首页与归档页只显示加密提示，本地搜索不收录正文。加密文章中的图片同样会生成 WebP 响应式版本，解锁后正常加载。

密码与页脚「总访问量」保持一致，会随站点访问量变化；每次打开页面时以页脚当前数字为准。

> 与 PDF 图书馆一样，这是纯前端门禁。GitHub Pages 无法提供服务端访问控制，payload 仍可从页面源码中解码；请勿用它保护真正敏感的机密信息。

## 构建与部署

```bash
npx hexo clean
npx hexo generate
npx hexo deploy
```

或使用 npm 脚本：

```bash
npm run clean
npm run build
npm run deploy
```

部署配置在 `_config.yml` 末尾：

```yaml
deploy:
  type: git
  repo: git@github.com:hyw-zero/hyw-zero.github.io.git
  branch: master
```

`hexo deploy` 只负责推送已生成的 `public/`。**修改文章或图片后，必须先 `hexo generate`，再部署**；否则线上仍是旧内容。

## 自定义

| 文件 | 用途 |
| --- | --- |
| `_config.yml` | 站点信息、URL、文章目录、图片优化、PDF 目录、部署 |
| `_config.next.yml` | NexT 主题：菜单、头像、社交链接、代码高亮、Fancybox、本地搜索、访问统计 |
| `source/_data/styles.styl` | 深色配色、文章排版、背景、PDF 目录样式、移动端适配 |
| `source/_data/variables.styl` | 字体栈等变量 |
| `source/_data/languages.yml` | 菜单等文案的翻译覆盖（如「图书」） |
| `source/_data/body-end.njk` | Live2D、点击爱心、音乐播放器注入 |
| `source/_data/head.njk` | 预连接访问统计、预加载首屏字体 |
| `source/_data/post-body-end.njk` | 文章底部版权声明 |
| `source/_data/post-gate.njk` | 加密文章的解锁表单 |
| `source/js/a11y.js` | 侧栏按钮键盘操作等无障碍增强 |
| `source/js/live2d-autoload.js` | Live2D 启动逻辑（本地组件、提示语与模型） |
| `source/js/pdf-gate.js` | 密码门禁：仅图书目录与加密文章加载 |
| `source/js/nemo-player.js` | NEMO FM：可见时再加载 APlayer、歌单回退、错误跳过 |
| `scripts/post-encryption.js` | 构建期文章加密：把正文转为 base64 payload |
| `scripts/accessibility.js` | 构建期补充侧栏按钮的无障碍名称 |
| `scripts/busuanzi-compat.js` | 构建期把 Busuanzi 脚本延迟到 DOM 就绪，确保页脚计数能写入 |
| `source/js/busuanzi.js` | 页脚计数显示，主计数不可用时切换到 busuanzi.cc 备份 |
| `source/js/clicklove.js` | 点击爱心：CSS 动画、节点自动回收 |
| `source/lib/aplayer/` | APlayer 静态资源（本地加载，不依赖 CDN） |
| `source/lib/live2d/` | Live2D 组件、提示语与 6 个本地模型（不依赖 CDN） |

`source/_data/` 下的文件会覆盖主题默认值，升级 NexT 时无需改动 `node_modules`。

## 常见问题

**本地预览没有 `srcset` / WebP？**
`hexo server` 不落盘。改用：

```bash
npx hexo generate
npx hexo server --static
```

**图片没有被优化？**
检查图片是否满足 `min_width`、`min_bytes`；修改过配置后建议 `npx hexo clean`。首次构建较慢属于正常现象。

**`sharp` 安装失败？**
确认 Node 版本为 20 LTS 及以上，然后重试 `npm install`；必要时执行 `npm rebuild sharp`。

**新增 PDF 后目录里没有？**
目录页在构建时扫描 `source/pdf/` 生成，放好文件后需要重新 `npx hexo generate`；部署前同样要先生成。文件名会自动作为标题（去掉 `.pdf` 后缀）。

**看板娘不显示或模型空白？**
看板娘组件、提示语与模型都放在 `source/lib/live2d/`，页面不再请求 jsDelivr。若模型空白，先确认 `/lib/live2d/model_list.json` 和 `/lib/live2d/model/Potion-Maker/Tia/index.json` 可以访问，再 `npx hexo clean && npx hexo generate` 并强制刷新缓存。替换默认模型时，修改 `source/js/live2d-autoload.js` 中的 `modelId`（对应 `source/lib/live2d/model_list.json` 的模型列表下标）。

**NEMO FM 显示「重试」或无法播放？**
播放器通过公共 Meting API 读取网易云歌单，接口偶尔会限流。点击右上角「重试」即可；若长期不可用，可在 `source/js/nemo-player.js` 中调整 `SOURCES`（接口顺序）或 `PLAYLIST.id`（歌单 ID）。播放失败的曲目会自动跳过。

**部署成功但线上还是旧图？**
GitHub Pages 与浏览器都有缓存，先 `Ctrl + F5` 强制刷新；再确认 `master` 分支已包含最新提交。

## 分支说明

| 分支 | 内容 | 是否手改 |
| --- | --- | --- |
| `hexo` | Hexo 源码、文章、主题配置 | ✅ 日常修改 |
| `master` | 生成的静态站点（GitHub Pages） | ❌ 由部署自动覆盖 |

## 致谢

- [Hexo](https://hexo.io/)
- [NexT](https://theme-next.js.org/)
- 文章为原创学习笔记，转载请注明出处。
