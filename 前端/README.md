# qi-web 前端

TS/CSS 源码 → esbuild → `../assets/`（**产物签入仓库**）。

为什么产物要签入：用 qi-web 的人不该被迫装 node。只有要改前端框架/运行时源码的人才跑构建。

```bash
npm ci && npm run build     # 构建全部 4 份产物并刷新 ../页面/前端资产.qi
npm run typecheck           # TypeScript 严格类型检查
npx vitest run              # 运行全套单元测试（13 套件 / 167 用例）
```

## 源码与产物

| 文件 | 产物 | 说明 |
| --- | --- | --- |
| `src/app.ts` + `src/app/*` | `../assets/qiui-app.js` | **QiUI 双模前端框架**（`window.Qi` / `window.qi`，~13 KB gzipped）：细粒度 Signals + Proxy Store、`q-*` HTML 声明式指令、`qi.html`/`qi.svg`/`qi.each` 零构建模板组件、`qi.api`/`qi.live`/`qi.ai` 协议层、路由与 Toast/Modal |
| `src/live.ts` 等 | `../assets/qiui-core.js` | LiveView HTML 轨运行时：WS 连接与重连、声明式绑定、DOM morph、确认框 |
| `src/live-json.ts` + `src/json-patch.ts` | `../assets/qiui-json.js` | 实时 JSON 轨客户端：`window.qiLiveJson` / `qiLiveJsonSSE` / `qiJsonPatch`（RFC 6902） |
| `src/qiui.css` | `../assets/qiui.css` | 应用样式表：设计令牌 + 基础元素 + 组件类 |

构建同时生成 `../页面/前端资产.qi`，把四份产物各作为一个原始字符串常量嵌进 qi（`前端框架脚本源()` / `运行时脚本源()` / `JSON运行时脚本源()` / `样式源()`）。应用调用 `应用.启用前端框架()` 即可直接从二进制内存响应 `/_qi/qiui-app.js` 与 `/_qi/qiui.css`，无需分发外部静态目录或安装 Node。

## 两条约束

- **产物里不能有反引号**：它要塞进 qi 的反引号原始字符串。esbuild 关掉了模板字面量（`supported: {'template-literal': false}`），构建脚本还会转义并校验。
- **代码标识一律英文**：HTML 属性名、JS 标识符、CSS 类名、上行协议键一律英文；中文只出现在 qi 源码、注释与面向用户的文案里。
