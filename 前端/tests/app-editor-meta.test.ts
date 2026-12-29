import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Qi } from '../src/app';

const here = dirname(fileURLToPath(import.meta.url));
const assetDir = join(here, '..', '..', 'assets');

describe('QiUI 编辑器元数据（qiui.d.ts 与 qiui.html-data.json）', () => {
  it('qiui.d.ts 完整声明 Qi 顶层与 Qi.ai 全部导出键', () => {
    const dts = readFileSync(join(assetDir, 'qiui.d.ts'), 'utf8');
    expect(dts).toContain('interface QiFramework');
    expect(dts).toContain('declare const Qi: QiUI.QiFramework');
    expect(dts).toContain('interface Window');
    for (const key of Object.keys(Qi)) {
      const re = new RegExp(`\\b${key}\\b`);
      expect(dts, `qiui.d.ts 缺少顶层成员 Qi.${key}`).toMatch(re);
    }
    for (const key of Object.keys(Qi.ai)) {
      const re = new RegExp(`\\b${key}\\b`);
      expect(dts, `qiui.d.ts 缺少 Qi.ai.${key}`).toMatch(re);
    }
  });

  it('qiui.html-data.json 合法并覆盖所有内置组件与核心指令', () => {
    const raw = readFileSync(join(assetDir, 'qiui.html-data.json'), 'utf8');
    const data = JSON.parse(raw) as {
      version: number;
      tags: Array<{ name: string; attributes?: Array<{ name: string }> }>;
      globalAttributes: Array<{ name: string }>;
    };
    expect(data.version).toBe(1.1);
    const tagNames = new Set(data.tags.map((t) => t.name));
    for (const builtin of [
      'qi-card',
      'qi-badge',
      'qi-modal',
      'qi-tabs',
      'qi-segmented',
      'qi-kpi-group',
      'qi-kpi',
      'qi-popover',
      'qi-drawer',
      'qi-select',
      'qi-empty',
      'qi-theme-toggle',
      'qi-agent-message',
      'qi-skeleton',
    ]) {
      expect(tagNames.has(builtin), `html-data 缺少内置标签 <${builtin}>`).toBe(true);
    }
    const attrNames = new Set(data.globalAttributes.map((a) => a.name));
    for (const attr of [
      'q-scope',
      'q-text',
      'q-html',
      'q-show',
      'q-if',
      'q-for',
      'q-key',
      'q-model',
      'q-ref',
      'q-link',
      'q-component',
      'q-include',
      'q-define',
      'q-props',
      'q-cloak',
      'q-skeleton',
      '@click',
      '@submit.prevent',
      ':class',
      ':style',
      'data-qi-manual',
      'data-qi-skeleton',
      'data-qi-skeleton-manual',
    ]) {
      expect(attrNames.has(attr), `html-data 缺少指令 ${attr}`).toBe(true);
    }
  });
});
