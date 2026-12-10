# 班级操行分管理系统

单班级、双学期、数据永久保存的操行分量化考核系统。前端一个 HTML，后端一个 API 文件，数据放 Cloudflare D1，图片放 R2。零构建，Git 推送自动发布。

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `index.html` | 全站前端（登录、名册、细则、录入、详情、整改、账号、学期、审计、设置） |
| `functions/api/[[route]].js` | 全部后端接口，`/api/*` 都走这里 |
| `worker.js` | Worker 入口：`/api/*` 交给上面的文件，其余交给静态资源 |
| `wrangler.toml` | Worker 配置：入口、静态资源、D1、R2 绑定 |
| `.assetsignore` | 防止源码、脚本、截图被当成静态文件公开 |
| `schema.sql` | D1 建表脚本（11 张表 + 4 个索引），可重复执行 |
| `schema-english.sql` | 纯 ASCII 版建表脚本，控制台粘贴或终端不认中文时用它 |

<!--editor-kit-table-meta=%7B%22version%22%3A1%2C%22cells%22%3A%5B%7B%22row%22%3A2%2C%22col%22%3A1%2C%22ops%22%3A%5B%7B%22insert%22%3A%22*%22%2C%22attributes%22%3A%7B%22lmkr%22%3A%221%22%7D%7D%2C%7B%22insert%22%3A%22%E5%85%A8%E9%83%A8%E5%90%8E%E7%AB%AF%E6%8E%A5%E5%8F%A3%EF%BC%8C%22%7D%2C%7B%22insert%22%3A%22%2Fapi%2F*%22%2C%22attributes%22%3A%7B%22inlineCode%22%3A%22true%22%7D%7D%2C%7B%22insert%22%3A%22%20%E9%83%BD%E8%B5%B0%E8%BF%99%E9%87%8C%5Cn%22%7D%5D%7D%2C%7B%22row%22%3A3%2C%22col%22%3A1%2C%22ops%22%3A%5B%7B%22insert%22%3A%22*%22%2C%22attributes%22%3A%7B%22lmkr%22%3A%221%22%7D%7D%2C%7B%22insert%22%3A%22Worker%20%E5%85%A5%E5%8F%A3%EF%BC%9A%22%7D%2C%7B%22insert%22%3A%22%2Fapi%2F*%22%2C%22attributes%22%3A%7B%22inlineCode%22%3A%22true%22%7D%7D%2C%7B%22insert%22%3A%22%20%E4%BA%A4%E7%BB%99%E4%B8%8A%E9%9D%A2%E7%9A%84%E6%96%87%E4%BB%B6%EF%BC%8C%E5%85%B6%E4%BD%99%E4%BA%A4%E7%BB%99%E9%9D%99%E6%80%81%E8%B5%84%E6%BA%90%5Cn%22%7D%5D%7D%5D%7D-->

## 部署方式 A：Workers + GitHub（新版控制台默认，推荐）

仓库根目录必须能直接看到 `index.html`、`worker.js`、`functions/`、`wrangler.toml`。

1. **建 D1 并建表**：控制台 → 存储和数据库 → D1 → 创建 `class-manager-db`；进「控制台」粘贴 `schema-english.sql` 执行。校验 `SELECT COUNT(*) FROM users;` 返回 0。
2. **建 R2 桶**：R2 → 创建 `class-evidence`（全小写）。
3. **填配置**：把 `wrangler.toml` 里的 `database_id` 换成 D1 页面显示的 Database ID，`bucket_name` 换成你的桶名；`name` 与 Cloudflare 项目名一致。
4. **连接 Git**：Workers & Pages → Create → 选仓库，进入「设置您的应用程序」后按下面填：
    - 项目名称：`liuping`（或你自己的名字，需与 `wrangler.toml` 的 `name` 一致）
    - 构建命令：**留空**
    - 部署命令：`npx wrangler deploy`（默认值，不改）
    - 预览命令：`npx wrangler versions upload`（默认的 `npx wrangler preview` 已废弃，必须改）
    - 启用预览构建：可开可关
5. 点「部署」。成功后地址是 `https://<项目名>.<子域>.workers.dev`。
6. 打开 `/api/health`，应返回 `{"ok":true,"data":{"initialized":false,"db":"d1"}}`；再打开首页完成初始化，设主账号密码。

> 构建报「Couldn't find a D1 database with ID …」= `database_id` 还是占位符或填错；报「Missing entry-point」= 仓库根目录没有 `worker.js`。

## 部署方式 B：Pages 项目（老入口）

如果控制台里选的是 Pages 而不是 Worker，就不需要 `worker.js` 和 `wrangler.toml`，把这两个文件删掉（否则 Pages 读到 Worker 配置会报错），然后：

- Framework preset：None
- Build command：留空
- Build output directory：`/`
- 部署后到 Settings → Bindings 加 `DB`（D1）和 `BUCKET`（R2），再 Retry deployment

## 命令行部署（可选）

```bash
# Worker 方式
wrangler deploy

# Pages 方式
wrangler pages deploy . --project-name=<项目名>
```

## 评优与打印

- **评优名单**（仅主账号可见）：按学期总分筛选，可设名额、最低总分、是否排除单次扣 ≥10 分的学生；支持导出 CSV、打印 A4 名单（带班主任签字栏）。
- **周/月小结打印**：首页「周/月小结」弹窗里点「打印报表」，输出 A4 纵向全班表，含加分/减分合计、人均净增、名次、学期累计，表头跨页重复。
- 打印走浏览器原生打印：在打印对话框里把「页眉页脚」关掉、纸张选 A4，就是干净的一页纸；手机上会调起系统打印/存 PDF。
- 评优结果留档（谁在哪学期获什么奖）需要新增 `awards` 表，属二期。

## 权限模型

| 角色 | 查看 | 录入 | 改名册/项目、作废 | 改分值 | 账号/学期/设置 |
| --- | --- | --- | --- | --- | --- |
| `read` 只读 | ✅ | ❌ | ❌ | ❌ | ❌ |
| `entry` 录入 | ✅ | ✅ | ❌ | ❌ | ❌ |
| `edit` 可修改 | ✅ | ✅ | ✅ | 需单独开「改分值」 | ❌ |
| `admin` 主账号 | ✅ | ✅ | ✅ | ✅ | ✅ |

<!--editor-kit-table-meta=%7B%22version%22%3A1%2C%22cells%22%3A%5B%7B%22row%22%3A1%2C%22col%22%3A0%2C%22ops%22%3A%5B%7B%22insert%22%3A%22*%22%2C%22attributes%22%3A%7B%22lmkr%22%3A%221%22%7D%7D%2C%7B%22insert%22%3A%22read%22%2C%22attributes%22%3A%7B%22inlineCode%22%3A%22true%22%7D%7D%2C%7B%22insert%22%3A%22%20%E5%8F%AA%E8%AF%BB%5Cn%22%7D%5D%7D%2C%7B%22row%22%3A2%2C%22col%22%3A0%2C%22ops%22%3A%5B%7B%22insert%22%3A%22*%22%2C%22attributes%22%3A%7B%22lmkr%22%3A%221%22%7D%7D%2C%7B%22insert%22%3A%22entry%22%2C%22attributes%22%3A%7B%22inlineCode%22%3A%22true%22%7D%7D%2C%7B%22insert%22%3A%22%20%E5%BD%95%E5%85%A5%5Cn%22%7D%5D%7D%2C%7B%22row%22%3A3%2C%22col%22%3A0%2C%22ops%22%3A%5B%7B%22insert%22%3A%22*%22%2C%22attributes%22%3A%7B%22lmkr%22%3A%221%22%7D%7D%2C%7B%22insert%22%3A%22edit%22%2C%22attributes%22%3A%7B%22inlineCode%22%3A%22true%22%7D%7D%2C%7B%22insert%22%3A%22%20%E5%8F%AF%E4%BF%AE%E6%94%B9%5Cn%22%7D%5D%7D%2C%7B%22row%22%3A4%2C%22col%22%3A0%2C%22ops%22%3A%5B%7B%22insert%22%3A%22*%22%2C%22attributes%22%3A%7B%22lmkr%22%3A%221%22%7D%7D%2C%7B%22insert%22%3A%22admin%22%2C%22attributes%22%3A%7B%22inlineCode%22%3A%22true%22%7D%7D%2C%7B%22insert%22%3A%22%20%E4%B8%BB%E8%B4%A6%E5%8F%B7%5Cn%22%7D%5D%7D%5D%7D-->

- 主账号一个，子账号不限；`can_edit_score` 是独立开关。
- 区间项目只有开了「改分值」的账号能在区间内调，其他人按默认值记录。
- 记录保存录当时的分值快照，之后改细则不影响历史账。
- 「评优名单」仅 `admin` 可见，导出和打印也只在主账号里有入口。

## 规则落地

- 每学期初始 100 分（可改），实时总分 = 初始分 + 未作废记录之和。
- 四大类：考勤、作业、纪律、其他；清洁卫生挂在「其他」下用子分组区分。
- 四种分值形态：固定、区间、分档（竞赛 10 档）、按数量累乘（次/节/门次）。
- 班干部违纪 ×2，服务端二次校验。
- 单次扣 ≥10 自动生成「罚抄 + 90 分笔试」；「按细则生成」按学生汇总扣分生成义务劳动任务，重复执行不累加。
- 80 分提示联系家长、60 分提示回家反思，阈值可改；班干部累计扣分达上限提示撤职。
- 记录可作废（保留痕迹），审计日志保留最近 200 条。

## 演示模式

直接双击 `index.html`，或后端未连通时，前端自动用浏览器 localStorage 演示：

| 账号 | 密码 | 角色 |
| --- | --- | --- |
| `admin` | `123456` | 主账号 |
| `teacher` | `123456` | 可修改 + 改分值 |
| `recorder` | `123456` | 录入 |
| `parent` | `123456` | 只读 |

演示数据仅在本机，不能多人共享；正式使用必须部署 D1。

## 已知边界

- 图片依赖 R2，单张 ≤ 5 MB；未绑定时自动降级为文字佐证。
- CSV 导入按表头识别，重复学号跳过不覆盖。
- 家长端、评语生成、评优导出留待二期。
