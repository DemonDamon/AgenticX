# @agenticx/ui 模块总结

> 结论生成时间：2026-12-02（target cd5471bb）

## 模块概述

`@agenticx/ui` 是 Enterprise 前台/后台共用的**设计系统包**（React 19 + Radix + Tailwind v4 + CVA + tailwind-merge + Recharts + sonner + lucide + cmdk）。**无构建产物**——`package.json` 的 `main`/`types` 都指向 `./src/index.ts`，`build` 脚本仅为 `tsc --noEmit`（只类型检查、不 emit），消费方通过 Next.js `transpilePackages` 在源码层面消费。它是 Enterprise UI 设计 token 的**单一来源**（`src/themes/base.css`）。

## 目录结构

```
packages/ui/
├── package.json                # main → ./src/index.ts（source-only 消费，build = tsc --noEmit）
├── tsconfig.json
└── src/
    ├── index.ts                # 单 barrel：cn + 24 原语 + 布局 + 数据 + 图表 + 品牌 + 主题
    ├── lib/cn.ts               # tailwind-merge + clsx 的 cn()
    ├── components/
    │   ├── ui/                 # 24 个 shadcn 风格原语：button, card, input, textarea,
    │   │                       #   scroll-area, tooltip, select, separator, avatar,
    │   │                       #   dropdown-menu, tabs, label, dialog, badge, table,
    │   │                       #   alert, sheet, skeleton, popover, checkbox, switch,
    │   │                       #   progress, command, sonner
    │   ├── layout/             # GridBackdrop, PageHeader, Breadcrumb, EmptyState, StatCard
    │   ├── data/               # DataTable；citation-view（视图类型）；CitationEvidencePanel
    │   └── charts/             # ChartCard + theme.ts（chartPalette + chartColors）
    ├── branding/               # MachiAvatar.tsx, locale.tsx, useUiTheme.ts, locale-constants.ts
    └── themes/
        ├── base.css            # 唯一 token 源：OKLCH · 近黑品牌色 · Tailwind v4 @theme inline
        └── runtime-brand.ts    # buildBrandThemeVars()：HSL 品牌色覆盖（primary/secondary/accent）
```

## 关键导出

- **工具**：`cn`（tailwind-merge + clsx）
- **shadcn 原语**（24 个）：button / card / input / textarea / scroll-area / tooltip / select / separator / avatar / dropdown-menu / tabs / label / dialog / badge / table / alert / sheet / skeleton / popover / checkbox / switch / progress / command / sonner
- **布局**：`GridBackdrop, PageHeader, Breadcrumb, EmptyState, StatCard`
- **数据**：`DataTable`（基于 `@tanstack/react-table`）；`CitationView` / `CitationItem` / `CitationConflict` 等（`citation-view.ts`）；`CitationEvidencePanel`；`formatConfidence`、`assertCitationViewShape`、`buildBrandACitationFixture`
- **图表**：`ChartCard`；`chartPalette` / `chartColors` 及 `chartTooltipStyle`、`chartLabelStyle`、`chartAxisTickProps`、`chartLegendWrapperStyle`（`components/charts/theme.ts`）
- **品牌 / 主题**：`MachiAvatar`、locale provider、`useUiTheme`、`buildBrandThemeVars`

## 显著模式

- **Source-only 消费**：`main` 指 `./src/index.ts`，不打包；消费 app 走 Next.js `transpilePackages`，无独立产物
- **OKLCH 品牌 token 单一来源**：`base.css` 主色为近黑/近白（与官网一致），`accent` / `--sidebar-accent` 为中性浅底用于悬停与选中，非整块饱和色；`@theme inline` 暴露 Tailwind v4 utility（`bg-background` / `text-foreground` / `border-border`…），`@custom-variant dark` 让 `dark:` 在 `<html class="dark">` 命中；保留 `--machi-*` alias 做向后兼容
- **三态主题**：`useUiTheme` 支持 `system / dark / light`，持久化到 localStorage `agenticx-ui-theme`，暴露 `resolved` 与 `toggle()`，`system` 模式订阅 `matchMedia` 变化
- **CVA + tailwind-merge** 实现 variant 组合；Radix 作 headless 层
- **运行时品牌覆盖**：`buildBrandThemeVars` 把 `BrandConfig` 的 `primary/secondary/accent_color` 转成 `--ui-color-*` CSS vars（HSL，带 fallback），与 `@agenticx/branding`（空 stub）互补——真实 branding 组件都在本包

## 与 Enterprise 其他模块的关系

| 关联 | 形态 | 说明 |
|---|---|---|
| `apps/admin-console`、`apps/web-portal`、所有 `features/*`、`customers/*` | 直接 import | 全平台统一 UI 原语与 token |
| `packages/branding` | 互补 | branding 是空 stub；本包包含真实 branding 组件 |
| `packages/config` | 间接 | `BrandConfigSchema` 喂给 `buildBrandThemeVars` 做运行时品牌覆盖 |


## 增量（8ebec3b5 → 30e57496）

- `src/components/data/DataTable.tsx`：表格交互增强（分页/空态与列状态；仍为 `@tanstack/react-table` 包装）。无新原语、无 token 体系变更。

## 增量（30e57496 → 22d051f5）

- `src/themes/base.css`：品牌 token 从 indigo/violet 切到近黑主色 + 中性强调（`--primary*`、`--accent*`、`--ring`；侧栏 `--sidebar-accent*`）；`--chart-1` / `--chart-5` 等图表色在亮/暗两套同步调整。
- `src/branding/MachiAvatar.tsx`：默认 `src="/near-logo.png"`；图片 `object-contain`；移除默认 logo 的 `rounded-md` 与 `dark:invert`；`aria-label` / `alt` 为 Near（组件导出名仍为 `MachiAvatar`）。
- `src/components/charts/ChartCard.tsx`：`BarCard` / `BarChartCardProps` 新增 `horizontal?: boolean`；为 true 时用 Recharts `layout="vertical"`（类目在 `YAxis`、`width={148}`，数值在 `XAxis type="number"`），适合较长名称的 Top 列表；纵向柱图路径不变（仍支持 `stacked`）。
- `src/index.ts`：barrel 额外导出 `chartTooltipStyle`、`chartLabelStyle`、`chartAxisTickProps`、`chartLegendWrapperStyle`。

## 增量（22d051f5 → cebdabd5）

- `src/components/data/citation-view.ts`：新增与 `citation-ui-contract` 对齐的 `CitationView` 视图类型、`CITATION_VIEW_KEYS` / `CITATION_ITEM_KEYS`、`formatConfidence`、`assertCitationViewShape`、`buildBrandACitationFixture`。
- `src/components/data/CitationEvidencePanel.tsx`：前台/后台共用的引用证据面板（`CitationEvidencePanel` / `CitationEvidencePanelProps`），展示 citations、conflicts、missing 与可选 `summary`。
- `src/components/ui/dialog.tsx`：`DialogContent` 增加 `max-h-[calc(100vh-2rem)]` 与 `overflow-y-auto`，长内容弹窗可纵向滚动。
- `src/index.ts`：barrel 导出 `citation-view` 与 `CitationEvidencePanel`。
- `package.json`：`@types/react` 升至 `19.3.0`（devDependency）。

## 增量（cebdabd5 → cd5471bb）

- `package.json`：`lucide-react` `^0.542.0` → `^1.76.0`（dependencies）；`@types/react` `19.3.0` → `19.3.1`（devDependencies）。无脚本、`main`/`types` 入口或 barrel 导出契约变更。
