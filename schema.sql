-- 班级操行分管理系统 · Cloudflare D1 建表脚本
-- 使用方式：wrangler d1 execute <数据库名> --remote --file=./schema.sql
-- 重复执行安全（IF NOT EXISTS）

PRAGMA foreign_keys = ON;

-- ---------- 账号 ----------
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'read',   -- admin / edit / entry / read
  can_edit_score INTEGER NOT NULL DEFAULT 0,    -- 是否允许修改项目分值
  pwd_hash      TEXT NOT NULL,
  pwd_salt      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active', -- active / disabled
  created_at    TEXT NOT NULL,
  created_by    INTEGER
);

-- ---------- 会话 ----------
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  user_agent TEXT
);

-- ---------- 登录失败记录（限流） ----------
CREATE TABLE IF NOT EXISTS login_fails (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  username   TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- ---------- 学期 ----------
CREATE TABLE IF NOT EXISTS terms (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  academic_year TEXT NOT NULL,               -- 2026-2027
  term_index   INTEGER NOT NULL,             -- 1=上学期 2=下学期
  name         TEXT NOT NULL,                -- 2026—2027学年 上学期
  start_date   TEXT,
  end_date     TEXT,
  is_current   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL
);

-- ---------- 学生名册 ----------
CREATE TABLE IF NOT EXISTS students (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  no          TEXT NOT NULL UNIQUE,           -- 学号
  name        TEXT NOT NULL,
  gender      TEXT,                           -- 男 / 女
  birth       TEXT,                           -- YYYY-MM
  enroll_date TEXT,
  status      TEXT NOT NULL DEFAULT '在读',     -- 在读 / 转出 / 休学
  cadre       TEXT NOT NULL DEFAULT '',        -- 班委/课代表/小组长/寝室长，逗号分隔
  note        TEXT,
  sort_no     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- ---------- 考核大类 ----------
CREATE TABLE IF NOT EXISTS categories (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  code    TEXT NOT NULL UNIQUE,               -- attendance / homework / discipline / other
  name    TEXT NOT NULL,                      -- 考勤 / 作业 / 纪律 / 其他
  sort_no INTEGER NOT NULL DEFAULT 0
);

-- ---------- 考核小项目 ----------
CREATE TABLE IF NOT EXISTS items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id    INTEGER NOT NULL,
  name           TEXT NOT NULL,
  group_name     TEXT,                        -- 子分组，如「清洁卫生」
  direction      TEXT NOT NULL DEFAULT 'sub', -- add / sub
  value_type     TEXT NOT NULL DEFAULT 'fixed', -- fixed / range / tier
  score          INTEGER NOT NULL DEFAULT 0,  -- 固定分值（带符号）
  min_score      INTEGER,                     -- 区间下限（带符号）
  max_score      INTEGER,                     -- 区间上限（带符号）
  default_score  INTEGER,                    -- 区间默认值（带符号）
  tiers          TEXT,                        -- 分档：JSON [{label,value}]
  unit           TEXT,                        -- 次 / 节 / 门次
  owner          TEXT,                        -- 责任岗位
  evidence_required INTEGER NOT NULL DEFAULT 0,
  max_students   INTEGER,                     -- 单次人数上限
  dedupe         INTEGER NOT NULL DEFAULT 0,  -- 同一学生同一事件不可重复
  group_only     INTEGER NOT NULL DEFAULT 0,  -- 仅限整组/全班录入
  sort_no        INTEGER NOT NULL DEFAULT 0,
  active         INTEGER NOT NULL DEFAULT 1,
  updated_by     INTEGER,
  updated_at     TEXT,
  created_at     TEXT NOT NULL
);

-- ---------- 加减分记录 ----------
CREATE TABLE IF NOT EXISTS records (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id      TEXT NOT NULL,                -- 同一事件的记录共享 event_id
  student_id    INTEGER NOT NULL,
  term_id       INTEGER NOT NULL,
  item_id       INTEGER NOT NULL,
  item_name     TEXT NOT NULL,                -- 快照，改项目后历史不变
  item_cat      TEXT NOT NULL,                -- 快照分类
  delta         INTEGER NOT NULL,             -- 快照分值（带符号）
  quantity      REAL NOT NULL DEFAULT 1,      -- 数量（门次/节）
  occur_date    TEXT NOT NULL,
  remark        TEXT,
  evidence_text TEXT,
  media_key     TEXT,                         -- R2 对象键
  recorder_id   INTEGER,
  recorder_name TEXT,
  created_at    TEXT NOT NULL,
  voided        INTEGER NOT NULL DEFAULT 0,
  voided_by     INTEGER,
  voided_reason TEXT
);

-- ---------- 整改台账 ----------
CREATE TABLE IF NOT EXISTS rectifications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id  INTEGER NOT NULL,
  record_id   INTEGER,
  type        TEXT NOT NULL,                  -- labor=义务劳动 / copy=罚抄+笔试
  title       TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending', -- pending / done
  note        TEXT,
  created_at  TEXT NOT NULL,
  done_at     TEXT,
  created_by  INTEGER
);

-- ---------- 审计日志 ----------
CREATE TABLE IF NOT EXISTS audit_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER,
  user_name  TEXT,
  action     TEXT NOT NULL,                   -- item_update / record_void / student_delete ...
  entity     TEXT,
  entity_id  TEXT,
  detail     TEXT,
  created_at TEXT NOT NULL
);

-- ---------- 系统设置 ----------
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_records_student_term ON records (student_id, term_id, voided);
CREATE INDEX IF NOT EXISTS idx_records_item_term    ON records (item_id, term_id, voided);
CREATE INDEX IF NOT EXISTS idx_records_term_date    ON records (term_id, occur_date);
CREATE INDEX IF NOT EXISTS idx_sessions_user        ON sessions (user_id);


-- ---------- 学期评语 ----------
CREATE TABLE IF NOT EXISTS comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  term_id     INTEGER NOT NULL,
  student_id  INTEGER NOT NULL,
  content     TEXT NOT NULL DEFAULT '',
  source      TEXT NOT NULL DEFAULT 'manual',
  updated_by  INTEGER,
  updated_at  TEXT NOT NULL,
  UNIQUE (term_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_comments_term ON comments (term_id);


-- ---------- 公共服务 ----------
CREATE TABLE IF NOT EXISTS service_logs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  term_id       INTEGER NOT NULL,
  student_id    INTEGER NOT NULL,
  count         INTEGER NOT NULL DEFAULT 1,
  served_at     TEXT NOT NULL,
  place         TEXT,
  content       TEXT NOT NULL,
  hours         REAL,
  note          TEXT,
  verifier_name TEXT,
  created_by    INTEGER,
  created_at    TEXT NOT NULL,
  voided        INTEGER NOT NULL DEFAULT 0,
  voided_by     INTEGER,
  voided_reason TEXT
);

CREATE TABLE IF NOT EXISTS service_carry (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  term_id     INTEGER NOT NULL,
  student_id  INTEGER NOT NULL,
  count       INTEGER NOT NULL DEFAULT 0,
  from_term_id INTEGER,
  created_at  TEXT NOT NULL,
  created_by  INTEGER,
  UNIQUE (term_id, student_id)
);

CREATE TABLE IF NOT EXISTS user_student_links (
  user_id     INTEGER PRIMARY KEY,
  student_id  INTEGER NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_service_logs_term ON service_logs (term_id, student_id, voided);
CREATE INDEX IF NOT EXISTS idx_service_carry_term ON service_carry (term_id);

-- ---------- 家长访问 ----------
CREATE TABLE IF NOT EXISTS parent_tokens (
  student_id INTEGER PRIMARY KEY,
  token      TEXT NOT NULL UNIQUE,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  created_by INTEGER
);

CREATE INDEX IF NOT EXISTS idx_parent_tokens_token ON parent_tokens(token);
