# Mermaid 11.17.2

## 首选引擎 Beautiful Mermaid 1.1.3

`beautiful/` 包含 [Beautiful Mermaid](https://github.com/lukilabs/beautiful-mermaid) 1.1.3（MIT）、[elkjs](https://github.com/kieler/elkjs/tree/v0.11.0) 0.11.0（EPL-2.0）和 [entities](https://github.com/fb55/entities) 7.0.1（BSD-2-Clause）的浏览器合并构建和各自许可证。未修改依赖源文件。对应发行源码可从 npm 获取，包括 [elkjs 0.11.0](https://registry.npmjs.org/elkjs/-/elkjs-0.11.0.tgz)。

复现时在独立目录安装上述固定版本，禁用安装脚本。用项目 esbuild 将 `export {renderMermaidSVG,parseMermaid} from 'beautiful-mermaid'` 作为标准输入，设置 `bundle: true, format: 'iife', platform: 'browser', globalName: 'dtwBeauty', minify: true, legalComments: 'inline'`，将输出按 gzip 级别 9 压缩。校验值针对解压后的 JS。渲染时剔除外部字体导入并使用系统字体。

## 原生回退引擎

来自 npm 官方发行包 `mermaid@11.17.2` 的 `dist/mermaid.min.js`，保留原始许可注释，仅做 gzip 压缩。发行包 SHA-256 为 `6ad2f42c3fc26bbf9e45cbb6d11898972573ea52b33a5f4ff51952899f950ffd`。运行库解压后的完整性校验值见共享图表模块。升级时同步更新文件名、校验值与随附许可。
