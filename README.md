# 当班生产计划完成率看板

面向车间现场的实时生产看板：从 MES 拉取当班工单完成情况，按工序分组以大屏卡片形式呈现完成率、合格率、负责人与异常状态，支持 PC 大屏与 iPhone 独立 App（PWA）两种形态。

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | React 18 + TypeScript + Vite + React Router |
| 后端 | NestJS（SWC 编译）+ TypeScript |
| 平台 | 飞书妙搭（Miaoda）应用，部署在 `yanfeng.feishuapp.com/app/app_17k6t7t412g` |
| 外部数据 | 延锋 MES（HTTP 接口）、飞书多维表格（OpenAPI） |

## 看板与路由

| 路径 | 副标题 | 说明 |
|---|---|---|
| `/` | 银河路工厂 | 全厂总览（含车间汇总卡与各工序分组） |
| `/zpcj` | 装配车间 | 装配车间 |
| `/zscj` | 注塑车间 | 注塑车间 |
| `/smt-hjzp` | SMT装配车间 | 自动装配线 & 焊接 |
| `/smt-slbd` | 烧录&标定车间 | 烧录 & 标定 |
| `/yctj` | 异常停机 | 只显示当前停机工位（组内过滤） |
| `/ybsc` | 延班生产 | 只显示延班生产中工位（组内过滤） |
| `/config` | — | 配置中心（工位、工序、班组长、阈值） |

副标题是下拉菜单入口，可在上述看板间切换。

## 核心业务逻辑

### 完成率与配色

```
基准完成率 = (班次已过分钟 - 已发生休息分钟) ÷ (班次总时长 720 - 该工序总休息分钟)
h = 实际完成率 ÷ 基准完成率
h < 0.83 → 红；0.83 ≤ h ≤ 0.90 → 黄；h > 0.90 → 绿
```

延班卡片改用绝对阈值（<83% 红 / 83%~90% 黄 / >90% 绿）。

### 延班生产中

开班 ≤4 小时、当班有工单但无完成数时，查该产线上一班最后一次报工时间（`modifyDatetime` 最大值）：

- ≤10 分钟 → 整卡切换为上一班数据，标注「延班生产中」
- 否则显示当班

取数策略：开班 ≤30 分钟两班同查；30 分钟~4 小时按产线探测（缓存 60 秒）；>4 小时不判。

### 停机标记

数据来自飞书多维表格「产线状态上报」（`tbl04AOzxkpC7bBs`），**每 15 秒轮询**：

1. 按产线代码精确匹配，取**记录时间最新**的一条（记录时间 = 接口响应体 `created_time`）
2. 最新记录在当班 → `是否停机=是` 则标记
3. 最新记录不在当班 → 无工单不标记；有工单无完成数则标记；有工单有完成数则查 MES 报工记录自停机起始时间的累计产量，>30 件取消标记

卡片呈现：`停机` + `MM/DD hh:mm`（15px 红）+ `问题类型 · 停机原因`（12px 红，空值显示“未填写原因”）。

## 目录结构

```
completion-rate-dashboard/
├─ client/                  前端
│  ├─ public/               manifest.json / sw.js / icons（PWA）
│  └─ src/
│     ├─ api/               看板接口类型与请求
│     ├─ pages/DashboardPage    主看板（卡片、详情浮层、副标题菜单）
│     ├─ pages/ConfigPage       配置中心
│     ├─ pages/BurnCalPage      烧录&标定看板
│     └─ pwa.ts             PWA 注册与平台元信息注入
├─ server/                  后端
│  ├─ modules/dashboard/    MES 取数、聚合、停机判定
│  ├─ modules/config/       看板配置（平台文件存储）
│  └─ common/lark-openapi.ts    飞书开放接口封装
├─ scripts/                 预览快照与本地预览服务
└─ shared/                  前后端共享类型
```

## 本地运行

```bash
npm install

# 1) 配置环境变量（.env.local，已 gitignore）
#    YF_LOGIN_NAME / YF_LOGIN_PWD       MES 账号
#    YF_ORGANIZE_CODE                   组织编码，默认 C108
#    YF_MES_BASE                        MES 服务地址，默认 https://1.94.190.109:86
#    FEISHU_APP_ID / FEISHU_APP_SECRET  读取多维表格（或 LARK_APP_ID / LARK_APP_SECRET）

# 2) 拉一份 MES 快照供预览使用
node scripts/snapshot.mjs zpcj all

# 3) 启动本地预览（无需平台依赖）
node scripts/preview-server.mjs 5180
# 打开 http://127.0.0.1:5180/app/app_17k6t7t412g/zpcj
```

## 环境变量

| 变量 | 用途 | 必填 |
|---|---|---|
| `YF_LOGIN_NAME` / `YF_LOGIN_PWD` | MES 登录 | 是 |
| `YF_ORGANIZE_CODE` | MES 组织编码 | 否（默认 C108） |
| `YF_MES_BASE` | MES 服务地址（http/https 均支持） | 否（默认 `https://1.94.190.109:86`） |
| `FEISHU_APP_ID` / `FEISHU_APP_SECRET` | 读取多维表格停机数据 | 停机功能必填 |
| `LINE_STATUS_BASE_TOKEN` / `LINE_STATUS_TABLE_ID` | 停机数据表定位 | 否（有默认值） |

> 凭证一律通过环境变量注入，仓库中不包含任何密钥。

## 发布

```bash
npm run build                 # 前端 Vite 构建 + 后端 Nest 构建
# 平台侧走妙搭流水线：编译构建 → 变更检查 → 产物部署
```

## 版本记录

见 [CHANGELOG.md](./CHANGELOG.md)。
