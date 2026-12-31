// 构建 qi-web 前端资产：TS → 单文件 JS、CSS → 压缩样式表，同时生成 qi 侧常量。
//
// 产出（同一份源码两种取用方式）：
//   ../assets/qiui-core.js  ../assets/qiui.css   LiveView 运行时 + 应用样式表
//   ../assets/qiui-json.js                       实时 JSON 轨客户端（live-json.ts，独立产物）
//   ../assets/qiui-app.js                        QiUI 双模前端框架（Signals + q-* 指令 + qi.html + 协议层）
//   ../assets/qiui-admin.css                     管理后台样式表
//   ../页面/前端资产.qi           五份产物都作为原始字符串常量编译进二进制（单文件部署）
import { build, transform } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, 'src');
const assetDir = join(here, '..', 'assets');
mkdirSync(assetDir, { recursive: true });

async function minifyCss(file) {
  const src = readFileSync(join(srcDir, file), 'utf8');
  // legalComments:'none' 一定要带：避免头注释里出现 <\/style> 截断 qi 原始字符串
  const { code } = await transform(src, { loader: 'css', minify: true, legalComments: 'none' });
  return code.trim();
}

// 1. 运行时自带样式（确认框/断线提示 + QiUI Toast/cloak）
const runtimeCss = await minifyCss('runtime.css');
const appRuntimeCss = await minifyCss(join('app', 'app-runtime.css'));

// 2. 应用样式表：设计令牌 + 基础元素 + 组件类
const appCss = await minifyCss('qiui.css');
const adminCss = await minifyCss('admin.css');

// 3. 客户端运行时（三个独立入口：HTML 轨 live.ts、JSON 轨 live-json.ts、双模框架 app.ts）
async function bundle(entry) {
  return build({
    entryPoints: [join(srcDir, entry)],
    bundle: true,
    format: 'iife',
    target: ['es2018'],
    charset: 'utf8',
    minify: true,
    write: false,
    legalComments: 'none',
    define: {
      __QI_RUNTIME_CSS__: JSON.stringify(runtimeCss),
      __QI_APP_CSS__: JSON.stringify(appRuntimeCss),
    },
    // 关掉模板字面量：产物要能直接塞进 qi 的反引号原始字符串，里面不能有反引号
    supported: { 'template-literal': false },
  });
}
const built = await bundle('live.ts');
const builtJson = await bundle('live-json.ts');
const builtApp = await bundle('app.ts');

const escapeBackticks = (s) => s.replace(/`/g, '\\x60');
const js = escapeBackticks(built.outputFiles[0].text.trim());
const jsonJs = escapeBackticks(builtJson.outputFiles[0].text.trim());
const appJs = escapeBackticks(builtApp.outputFiles[0].text.trim());

writeFileSync(join(assetDir, 'qiui-core.js'), js + '\n');
writeFileSync(join(assetDir, 'qiui-json.js'), jsonJs + '\n');
writeFileSync(join(assetDir, 'qiui-app.js'), appJs + '\n');
writeFileSync(join(assetDir, 'qiui.css'), appCss + '\n');
writeFileSync(join(assetDir, 'qiui-admin.css'), adminCss + '\n');

for (const [label, text] of [
  ['JS', js],
  ['JSON JS', jsonJs],
  ['APP JS', appJs],
  ['CSS', appCss],
  ['ADMIN CSS', adminCss],
]) {
  if (text.includes('`')) {
    throw new Error(`${label} 产物里还有反引号，没法进 qi 原始字符串`);
  }
}

const qi = `// 本文件由 前端/build.mjs 生成，**不要手改**。
// 源码在 qi-web/前端/src/（live.ts / live-json.ts / app.ts + qiui.css / admin.css），改完跑 npm run build 重新生成。
//
// 为什么把资产塞进 qi 常量：应用要能单个二进制部署（无需分发 Node 或外部静态目录）。
包 Web;

// 客户端运行时：WS 连接、DOM morph、声明式绑定、确认框
公开 函数 运行时脚本源() : 字符串 {
    返回 \`${js}\`;
}

// 应用样式表：设计令牌 + 基础元素 + 组件类。换主题只要覆盖 :root 里的 --qi-*
公开 函数 样式源() : 字符串 {
    返回 \`${appCss}\`;
}

// 管理后台样式表，只有后台页面加载
公开 函数 后台样式源() : 字符串 {
    返回 \`${adminCss}\`;
}

// 实时 JSON 轨客户端（window.qiLiveJson / qiLiveJsonSSE / qiJsonPatch），与上面的运行时相互独立
公开 函数 JSON运行时脚本源() : 字符串 {
    返回 \`${jsonJs}\`;
}

// QiUI 双模前端框架（window.Qi / window.qi：Signals + q-* 指令 + qi.html/svg 模板 + api/live/ai 协议层 + 路由）
公开 函数 前端框架脚本源() : 字符串 {
    返回 \`${appJs}\`;
}
`;
writeFileSync(join(here, '..', '页面', '前端资产.qi'), qi);

const kb = (s) => (s.length / 1024).toFixed(1) + ' KB';
console.log(`qiui-core.js  ${kb(js)}  (内含运行时样式 ${kb(runtimeCss)})`);
console.log(`qiui-json.js  ${kb(jsonJs)}`);
console.log(`qiui-app.js   ${kb(appJs)}  (内含框架样式 ${kb(appRuntimeCss)})`);
console.log(`qiui.css      ${kb(appCss)}`);
console.log(`qiui-admin.css ${kb(adminCss)}`);
console.log(`前端资产.qi   已生成`);

// 4. 同步编辑器元数据（qiui.d.ts 与 qiui.html-data.json）到 qi-vscode 扩展目录（如在 monorepo 中）
const dtsPath = join(assetDir, 'qiui.d.ts');
const htmlDataPath = join(assetDir, 'qiui.html-data.json');
if (existsSync(htmlDataPath)) {
  JSON.parse(readFileSync(htmlDataPath, 'utf8'));
}
const vscodeDir = join(here, '..', '..', '..', 'qi', 'qi-vscode');
if (existsSync(vscodeDir)) {
  if (existsSync(dtsPath)) {
    mkdirSync(join(vscodeDir, 'types'), { recursive: true });
    copyFileSync(dtsPath, join(vscodeDir, 'types', 'qiui.d.ts'));
  }
  if (existsSync(htmlDataPath)) {
    mkdirSync(join(vscodeDir, 'data'), { recursive: true });
    copyFileSync(htmlDataPath, join(vscodeDir, 'data', 'qiui.html-data.json'));
  }
  console.log(`qi-vscode     已同步 types/qiui.d.ts 与 data/qiui.html-data.json`);
}
