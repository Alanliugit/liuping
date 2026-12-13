// 班级操行分管理系统 · Cloudflare Pages Functions 后端
// 路由文件：functions/api/[[route]].js   →  处理 /api/* 全部请求
// 依赖绑定：DB（D1 数据库）、BUCKET（R2 存储桶，可选，不绑定时图片走文字佐证）

/* ============================ 工具 ============================ */

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const ok = (data = {}, status = 200) => new Response(JSON.stringify({ ok: true, data }), { status, headers: JSON_HEADERS });
const fail = (status, message) => new Response(JSON.stringify({ ok: false, error: message }), { status, headers: JSON_HEADERS });

const nowISO = () => new Date().toISOString();
const todayStr = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
};

function hex(bytes) {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}
function randomHex(n = 32) {
  const buf = new Uint8Array(n);
  crypto.getRandomValues(buf);
  return hex(buf);
}
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return hex(new Uint8Array(buf));
}
async function pbkdf2(password, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/.{2}/g).map(h => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  // Cloudflare Workers 的 WebCrypto 限制 PBKDF2 迭代数 ≤ 100000，超过会直接抛错
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256);
  return hex(new Uint8Array(bits));
}
function parseCookies(header) {
  const out = {};
  (header || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}
function cookieHeader(request, token, maxAge) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `sid=${token}; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}
function roleRank(role) {
  return { read: 1, entry: 2, edit: 3, admin: 4 }[role] || 0;
}

/* ============================ 默认数据 ============================ */

const DEFAULT_SETTINGS = {
  class_name: '高二（3）班',
  initial_score: '100',
  warn_score: '80',
  danger_score: '60',
  cadre_limit: '10',
  allow_entry_evidence: '1'
};

// 依据《班级量化考核细则》整理的项目库
const DEFAULT_ITEMS = [
  // ——— 加分 ———
  ['纪律', '上课认真听讲、配合老师受表扬', 'add', 'fixed', 1, null, null, null, null, null, '纪律委员', 0, null, 0, 0, '课堂表现'],
  ['作业', '月考综合成绩前 5 名', 'add', 'fixed', 5, null, null, null, null, null, '学习委员', 0, 5, 0, 0, '学习成绩'],
  ['其他', '主动承担非个人劳动任务', 'add', 'range', 0, 1, 3, 2, null, null, '生活委员', 0, null, 0, 0, '清洁卫生'],
  ['其他', '竞赛获奖', 'add', 'tier', 0, null, null, null,
    JSON.stringify([
      { label: '市级以上 一等奖', value: 15 }, { label: '市级以上 二等奖', value: 10 }, { label: '市级以上 其他', value: 5 },
      { label: '县级 一等奖', value: 10 }, { label: '县级 二等奖', value: 5 }, { label: '县级 其他', value: 3 },
      { label: '校级 一等奖', value: 5 }, { label: '校级 二等奖', value: 3 }, { label: '校级 三等奖', value: 2 }, { label: '校级 其他', value: 1 }
    ]), null, '宣传委员', 1, null, 1, 0, '荣誉奖励'],
  ['其他', '校、班黑板报出编', 'add', 'fixed', 3, null, null, null, null, null, '宣传委员', 0, 5, 1, 0, '荣誉奖励'],
  ['其他', '黑板报编写优秀或获奖', 'add', 'range', 0, 3, 10, 5, null, null, '宣传委员', 0, null, 1, 0, '荣誉奖励'],
  ['其他', '好人好事、拾金不昧、受上级表扬', 'add', 'range', 0, 1, 5, 2, null, null, '班长', 0, null, 0, 0, '品行表现'],
  ['其他', '合理化建议被采纳', 'add', 'range', 0, 1, 3, 1, null, null, '班长', 0, null, 0, 0, '集体贡献'],
  ['其他', '积极参加班级活动并承担任务', 'add', 'range', 0, 1, 5, 2, null, null, '宣传委员', 0, null, 0, 0, '集体贡献'],
  ['其他', '寝室获流动红旗（全员）', 'add', 'fixed', 5, null, null, null, null, null, '班长', 0, null, 0, 1, '集体荣誉'],
  ['其他', '班级获流动红旗（全员）', 'add', 'fixed', 3, null, null, null, null, null, '班长', 0, null, 0, 1, '集体荣誉'],
  ['其他', '班干部职责分（月末评）', 'add', 'range', 0, 0, 10, 5, null, null, '老师', 0, null, 0, 0, '职责考核'],
  // ——— 减分：纪律 ———
  ['纪律', '上课不认真、影响他人，被点名批评', 'sub', 'fixed', -2, null, null, null, null, null, '纪律委员', 0, null, 0, 0, '课堂纪律'],
  ['纪律', '顶撞老师、拒不执行班干部安排', 'sub', 'fixed', -5, null, null, null, null, null, '纪律委员', 1, null, 0, 0, '课堂纪律'],
  ['纪律', '带手机进班级、寝室或玩手机', 'sub', 'fixed', -10, null, null, null, null, null, '班长', 1, null, 0, 0, '重大违纪'],
  ['纪律', '未按规定穿校服', 'sub', 'fixed', -3, null, null, null, null, null, '体育委员', 0, null, 0, 0, '仪容仪表'],
  ['纪律', '校服未穿完整', 'sub', 'fixed', -2, null, null, null, null, null, '体育委员', 0, null, 0, 0, '仪容仪表'],
  ['纪律', '仪容仪表不合学校管理规定', 'sub', 'fixed', -3, null, null, null, null, null, '班长', 0, null, 0, 0, '仪容仪表'],
  ['纪律', '烫发、染发、纹身、美甲', 'sub', 'fixed', -10, null, null, null, null, null, '班长', 1, null, 0, 0, '仪容仪表'],
  ['纪律', '打架斗殴、校内吸烟喝酒', 'sub', 'fixed', -50, null, null, null, null, null, '班长', 1, null, 0, 0, '重大违纪'],
  // ——— 减分：考勤 ———
  ['考勤', '迟到、早退', 'sub', 'fixed', -2, null, null, null, null, '次', '班长', 0, null, 0, 0, '出勤'],
  ['考勤', '课间无故迟到、请假上厕所', 'sub', 'fixed', -1, null, null, null, null, '次', '班长', 0, null, 0, 0, '出勤'],
  ['考勤', '旷课', 'sub', 'fixed', -10, null, null, null, null, '节', '班长', 1, null, 0, 0, '出勤'],
  ['考勤', '升旗、集会、三操无故缺席', 'sub', 'fixed', -5, null, null, null, null, null, '体育委员', 0, null, 0, 0, '集会出操'],
  ['考勤', '升旗、集会、三操迟到', 'sub', 'fixed', -2, null, null, null, null, null, '体育委员', 0, null, 0, 0, '集会出操'],
  ['考勤', '集会违纪、出操不认真', 'sub', 'fixed', -2, null, null, null, null, null, '体育委员', 0, null, 0, 0, '集会出操'],
  ['考勤', '集会违纪情节严重', 'sub', 'range', 0, -3, -5, -3, null, null, '体育委员', 0, null, 0, 0, '集会出操'],
  // ——— 减分：作业 ———
  ['作业', '作业未按时交', 'sub', 'fixed', -1, null, null, null, null, '门次', '学习委员', 0, null, 0, 0, '作业管理'],
  // ——— 减分：其他（清洁卫生等） ———
  ['其他', '每日寝室、清洁卫生未按时完成', 'sub', 'fixed', -1, null, null, null, null, null, '生活委员', 0, null, 0, 0, '清洁卫生'],
  ['其他', '清洁卫生任务逃跑', 'sub', 'fixed', -5, null, null, null, null, null, '生活委员', 0, null, 0, 0, '清洁卫生'],
  ['其他', '寝室卫生被扣分（已找到责任人）', 'sub', 'range', 0, -1, -10, -1, null, null, '生活委员', 0, null, 0, 0, '清洁卫生'],
  ['其他', '寝室卫生被扣分（找不到责任人）', 'sub', 'fixed', -1, null, null, null, null, null, '生活委员', 0, null, 0, 1, '清洁卫生'],
  ['其他', '“一平方米”包干区有垃圾未及时清除', 'sub', 'fixed', -1, null, null, null, null, null, '生活委员', 0, null, 0, 0, '清洁卫生'],
  ['其他', '大扫除无故缺席', 'sub', 'fixed', -5, null, null, null, null, null, '生活委员', 0, null, 0, 0, '清洁卫生'],
  ['其他', '卫生区、教室被扣分较多（值日生）', 'sub', 'fixed', -5, null, null, null, null, null, '生活委员', 0, null, 0, 1, '清洁卫生'],
  ['其他', '劳动委员检查通过前撤离卫生岗位', 'sub', 'fixed', -5, null, null, null, null, null, '生活委员', 0, null, 0, 0, '清洁卫生'],
  ['其他', '在教室食用违禁食物', 'sub', 'fixed', -2, null, null, null, null, null, '生活委员', 0, null, 0, 0, '清洁卫生'],
  ['其他', '将违禁食物带进教室', 'sub', 'fixed', -1, null, null, null, null, null, '生活委员', 0, null, 0, 0, '清洁卫生'],
  ['其他', '宿舍检查被扣分且找不到责任人（全寝）', 'sub', 'fixed', -2, null, null, null, null, null, '纪律委员', 0, null, 0, 1, '清洁卫生'],
  ['其他', '其他有损班级、学校荣誉事件', 'sub', 'range', 0, -5, -20, -5, null, null, '班长', 1, null, 0, 0, '重大违纪']
];

/* ============================ 初始化 ============================ */

async function ensureSeed(env, adminUsername, adminName, pwdHash, pwdSalt) {
  const ts = nowISO();
  const stmts = [];

  // 账号
  stmts.push(env.DB.prepare(
    'INSERT INTO users (username, display_name, role, can_edit_score, pwd_hash, pwd_salt, status, created_at) VALUES (?,?,?,?,?,?,?,?)'
  ).bind(adminUsername, adminName, 'admin', 1, pwdHash, pwdSalt, 'active', ts));

  // 四大类
  const cats = [['attendance', '考勤', 1], ['homework', '作业', 2], ['discipline', '纪律', 3], ['other', '其他', 4]];
  cats.forEach(([code, name, sort]) => {
    stmts.push(env.DB.prepare('INSERT INTO categories (code, name, sort_no) VALUES (?,?,?)').bind(code, name, sort));
  });

  // 设置
  Object.entries(DEFAULT_SETTINGS).forEach(([k, v]) => {
    stmts.push(env.DB.prepare('INSERT INTO settings (key, value) VALUES (?,?)').bind(k, v));
  });

  // 当前学期（上学期）
  const year = new Date().getFullYear();
  const academicYear = `${year}-${year + 1}`;
  stmts.push(env.DB.prepare(
    'INSERT INTO terms (academic_year, term_index, name, start_date, end_date, is_current, created_at) VALUES (?,?,?,?,?,?,?)'
  ).bind(academicYear, 1, `${academicYear}学年 上学期`, `${year}-09-01`, `${year + 1}-01-20`, 1, ts));

  await env.DB.batch(stmts);

  // 项目（依赖 category_id，需先查出）
  const catRows = await env.DB.prepare('SELECT id, name FROM categories').all();
  const catMap = {};
  catRows.results.forEach(c => { catMap[c.name] = c.id; });

  const itemStmts = DEFAULT_ITEMS.map((it, i) => {
    const [catName, name, direction, valueType, score, minS, maxS, defS, tiers, unit, owner, evidence, maxStu, dedupe, groupOnly, group] = it;
    return env.DB.prepare(
      `INSERT INTO items (category_id, name, group_name, direction, value_type, score, min_score, max_score, default_score, tiers, unit, owner, evidence_required, max_students, dedupe, group_only, sort_no, active, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`
    ).bind(catMap[catName], name, group || '', direction, valueType, score || 0, minS, maxS, defS, tiers, unit, owner, evidence, maxStu, dedupe, groupOnly, i + 1, nowISO());
  });
  await env.DB.batch(itemStmts);
}

/* ============================ 鉴权 ============================ */

async function currentUser(request, env) {
  const token = parseCookies(request.headers.get('Cookie')).sid;
  if (!token) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT s.user_id, s.expires_at, u.id, u.username, u.display_name, u.role, u.can_edit_score, u.status
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`
  ).bind(hash, nowISO()).first();
  if (!row || row.status !== 'active') return null;
  return row;
}

function requireRole(user, minRole) {
  return roleRank(user.role) >= roleRank(minRole);
}

/* ============================ 记录计算 ============================ */

function itemDelta(item, body, user) {
  // 返回 {delta, ok, message}
  if (item.value_type === 'fixed') return { delta: item.score };
  if (item.value_type === 'tier') {
    const tiers = JSON.parse(item.tiers || '[]');
    const t = tiers.find(x => x.value === Number(body.tierValue));
    if (!t) return { delta: tiers[0] ? tiers[0].value : 0 };
    return { delta: t.value };
  }
  // range：默认值受控，仅「可修改分值」权限者能在区间内调整
  const def = item.default_score != null ? item.default_score : (item.min_score || 0);
  if (body.value == null) return { delta: def };
  const v = Number(body.value);
  const lo = Math.min(item.min_score ?? v, item.max_score ?? v);
  const hi = Math.max(item.min_score ?? v, item.max_score ?? v);
  if (v < lo || v > hi) return { delta: def };
  if (!user.can_edit_score) return { delta: def };
  return { delta: v };
}

function autoRectifications(records) {
  // 依据细则 c 条：单次扣 ≥10 或累计下降≥10 → 罚抄；每扣 1 分 → 义务劳动 1 天
  const tasks = [];
  records.forEach(r => {
    if (r.delta >= 0) return;
    const pts = Math.abs(r.delta);
    tasks.push({ studentId: r.studentId, recordId: null, type: 'labor', title: `扣 ${pts} 分 → 义务劳动 ${pts} 天` });
    if (pts >= 10) tasks.push({ studentId: r.studentId, recordId: null, type: 'copy', title: `单次扣 ${pts} 分 → 罚抄班规 1 次并通过 90 分笔试` });
  });
  return tasks;
}

/* ============================ 主入口 ============================ */

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, '') || '/';
  const method = request.method.toUpperCase();

  try {
    return await route(request, env, url, path, method);
  } catch (e) {
    return fail(500, '服务器错误：' + (e && e.message ? e.message : String(e)));
  }
}

async function route(request, env, url, path, method) {
  /* ---------- 无需登录 ---------- */
  if (path === '/health') {
    const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    return ok({ initialized: cnt.n > 0, db: 'd1' });
  }

  if (path === '/setup' && method === 'POST') {
    const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    if (cnt.n > 0) return fail(403, '系统已初始化');
    const body = await request.json();
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!username || password.length < 6) return fail(400, '账号不能为空，密码至少 6 位');
    const salt = randomHex(16);
    const hash = await pbkdf2(password, salt);
    const displayName = String(body.displayName || '主账号').trim();
    await ensureSeed(env, username, displayName, hash, salt);
    const user = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(username).first();
    const token = randomHex(32);
    await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?,?,?,?)')
      .bind(await sha256(token), user.id, new Date(Date.now() + 30 * 864e5).toISOString(), nowISO()).run();
    return new Response(JSON.stringify({ ok: true, data: { username } }), {
      status: 200,
      headers: { ...JSON_HEADERS, 'set-cookie': cookieHeader(request, token, 2592000) }
    });
  }

  if (path === '/login' && method === 'POST') {
    const body = await request.json();
    const username = String(body.username || '').trim();
    const password = String(body.password || '');

    // 限流：10 分钟内失败 8 次
    const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const fails = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE username = ? AND created_at > ?')
      .bind(username, tenMinAgo).first();
    if (fails.n >= 8) return fail(429, '尝试过于频繁，请 10 分钟后再试');

    const user = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(username).first();
    if (!user || user.status !== 'active') {
      await env.DB.prepare('INSERT INTO login_fails (username, created_at) VALUES (?,?)').bind(username, nowISO()).run();
      return fail(401, '账号或密码错误');
    }
    const hash = await pbkdf2(password, user.pwd_salt);
    if (hash !== user.pwd_hash) {
      await env.DB.prepare('INSERT INTO login_fails (username, created_at) VALUES (?,?)').bind(username, nowISO()).run();
      return fail(401, '账号或密码错误');
    }
    const token = randomHex(32);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?,?,?,?)')
        .bind(await sha256(token), user.id, new Date(Date.now() + 30 * 864e5).toISOString(), nowISO()),
      env.DB.prepare('DELETE FROM login_fails WHERE username = ?').bind(username)
    ]);
    return new Response(JSON.stringify({
      ok: true,
      data: { username: user.username, displayName: user.display_name, role: user.role, canEditScore: !!user.can_edit_score }
    }), { status: 200, headers: { ...JSON_HEADERS, 'set-cookie': cookieHeader(request, token, 2592000) } });
  }


  /* ---------- 家长查询（免登录，仅凭查询码） ---------- */
  if (path === '/parent' && method === 'GET'){
    const t = String(url.searchParams.get('t') || '').trim().toLowerCase();
    if (!/^[a-f0-9]{20,64}$/.test(t)) return fail(404, '链接无效或已停用，请向班主任重新获取');
    const row = await env.DB.prepare('SELECT student_id, token, active FROM parent_tokens WHERE token = ? AND active = 1').bind(t).first();
    if (!row) return fail(404, '链接无效或已停用，请向班主任重新获取');
    const st = await env.DB.prepare('SELECT id, no, name, gender, cadre, status FROM students WHERE id = ?').bind(row.student_id).first();
    if (!st) return fail(404, '学生信息不存在，请联系班主任');
    const term = await env.DB.prepare('SELECT * FROM terms WHERE is_current = 1').first();
    const initRow = await env.DB.prepare("SELECT value FROM settings WHERE key = 'initial_score'").bind().first();
    const clsRow = await env.DB.prepare("SELECT value FROM settings WHERE key = 'class_name'").bind().first();
    const initial = Number(initRow ? initRow.value : 100) || 100;
    let records = [], comment = '', score = initial, svc = { owed: 0, carry: 0, done: 0, remaining: 0, extra: 0 };
    if (term){
      const sum = await env.DB.prepare('SELECT COALESCE(SUM(delta),0) AS s FROM records WHERE term_id = ? AND student_id = ? AND voided = 0')
        .bind(term.id, st.id).first();
      score = initial + (Number(sum.s) || 0);
      records = (await env.DB.prepare(
        `SELECT occur_date, item_name, item_cat, delta, remark FROM records
         WHERE term_id = ? AND student_id = ? AND voided = 0 ORDER BY occur_date DESC, id DESC`
      ).bind(term.id, st.id).all()).results;
      const c = await env.DB.prepare('SELECT content, updated_at FROM comments WHERE term_id = ? AND student_id = ?').bind(term.id, st.id).first();
      comment = c ? c.content : '';
      const all = await serviceSummary(env, term.id);
      const mine = all.rows.find(o => Number(o.student_id) === Number(st.id));
      if (mine) svc = { owed: mine.owed, carry: mine.carry, done: mine.done, remaining: mine.remaining, extra: mine.extra };
    }
    return ok({
      className: clsRow ? clsRow.value : '班级', termName: term ? term.name : '', initial,
      student: { no: st.no, name: st.name, gender: st.gender, cadre: st.cadre, status: st.status },
      score, records, comment, service: svc, updatedAt: nowISO()
    });
  }

  /* ---------- 以下均需登录 ---------- */
  const user = await currentUser(request, env);
  if (!user) return fail(401, '登录已过期，请重新登录');

  if (path === '/logout' && method === 'POST') {
    const token = parseCookies(request.headers.get('Cookie')).sid;
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
    return new Response(JSON.stringify({ ok: true }), {
      status: 200, headers: { ...JSON_HEADERS, 'set-cookie': 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' }
    });
  }

  if (path === '/me') {
    const link = await env.DB.prepare('SELECT student_id FROM user_student_links WHERE user_id = ?').bind(user.id).first();
    return ok({
      id: user.id, username: user.username, displayName: user.display_name,
      role: user.role, canEditScore: !!user.can_edit_score, studentId: link ? link.student_id : 0
    });
  }

  if (path === '/me/link' && method === 'POST') {
    const b = await request.json();
    const sid = Number(b.studentId) || 0;
    if (sid){
      const st = await env.DB.prepare('SELECT id FROM students WHERE id = ?').bind(sid).first();
      if (!st) return fail(404, '学生不存在');
      await env.DB.prepare('INSERT INTO user_student_links (user_id, student_id, created_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET student_id = excluded.student_id')
        .bind(user.id, sid, nowISO()).run();
    } else {
      await env.DB.prepare('DELETE FROM user_student_links WHERE user_id = ?').bind(user.id).run();
    }
    return ok({ studentId: sid });
  }

  if (path === '/bootstrap' && method === 'GET') {
    const terms = (await env.DB.prepare('SELECT * FROM terms ORDER BY academic_year DESC, term_index DESC').all()).results;
    const current = terms.find(t => t.is_current) || terms[0] || null;
    const cats = (await env.DB.prepare('SELECT * FROM categories ORDER BY sort_no').all()).results;
    const items = (await env.DB.prepare('SELECT * FROM items ORDER BY sort_no').all()).results;
    const settings = {};
    (await env.DB.prepare('SELECT key, value FROM settings').all()).results.forEach(r => { settings[r.key] = r.value; });
    const myLink = await env.DB.prepare('SELECT student_id FROM user_student_links WHERE user_id = ?').bind(user.id).first();
    return ok({
      me: { id: user.id, username: user.username, displayName: user.display_name, role: user.role, canEditScore: !!user.can_edit_score, studentId: myLink ? myLink.student_id : 0 },
      terms, currentTerm: current, categories: cats, items, settings,
      hasBucket: !!env.BUCKET
    });
  }

  /* ---------- 学生 ---------- */
  if (path === '/students' && method === 'GET') {
    const rows = (await env.DB.prepare('SELECT * FROM students ORDER BY sort_no, no').all()).results;
    return ok({ students: rows });
  }

  if (path === '/students' && method === 'POST') {
    if (!requireRole(user, 'edit')) return fail(403, '无权限');
    const b = await request.json();
    if (!b.no || !b.name) return fail(400, '学号与姓名必填');
    const dup = await env.DB.prepare('SELECT id FROM students WHERE no = ?').bind(String(b.no).trim()).first();
    if (dup) return fail(409, '学号已存在');
    const ts = nowISO();
    const res = await env.DB.prepare(
      `INSERT INTO students (no, name, gender, birth, enroll_date, status, cadre, note, sort_no, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(String(b.no).trim(), b.name.trim(), b.gender || '', b.birth || '', b.enrollDate || '', b.status || '在读',
      (b.cadre || '').trim(), b.note || '', Number(b.sortNo) || 0, ts, ts).run();
    await audit(env, user, 'student_create', 'student', res.meta.last_row_id, b.name);
    return ok({ id: res.meta.last_row_id });
  }

  if (/^\/students\/\d+$/.test(path) && method === 'PATCH') {
    if (!requireRole(user, 'edit')) return fail(403, '无权限');
    const id = Number(path.split('/')[2]);
    const b = await request.json();
    const before = await env.DB.prepare('SELECT * FROM students WHERE id = ?').bind(id).first();
    if (!before) return fail(404, '学生不存在');
    if (b.no && b.no !== before.no) {
      const dup = await env.DB.prepare('SELECT id FROM students WHERE no = ? AND id <> ?').bind(b.no, id).first();
      if (dup) return fail(409, '学号已存在');
    }
    await env.DB.prepare(
      `UPDATE students SET no=?, name=?, gender=?, birth=?, enroll_date=?, status=?, cadre=?, note=?, sort_no=?, updated_at=? WHERE id=?`
    ).bind(
      b.no ?? before.no, b.name ?? before.name, b.gender ?? before.gender, b.birth ?? before.birth,
      b.enrollDate ?? before.enroll_date, b.status ?? before.status, b.cadre ?? before.cadre,
      b.note ?? before.note, b.sortNo ?? before.sort_no, nowISO(), id
    ).run();
    await audit(env, user, 'student_update', 'student', id, before.name);
    return ok({ id });
  }

  if (/^\/students\/\d+$/.test(path) && method === 'DELETE') {
    if (!requireRole(user, 'edit')) return fail(403, '无权限');
    const id = Number(path.split('/')[2]);
    const st = await env.DB.prepare('SELECT name FROM students WHERE id = ?').bind(id).first();
    if (!st) return fail(404, '学生不存在');
    const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM records WHERE student_id = ? AND voided = 0').bind(id).first();
    if (cnt.n > 0) return fail(409, '该生已有 ' + cnt.n + ' 条记录，请先作废记录，或改为「转出」状态');
    await env.DB.prepare('DELETE FROM students WHERE id = ?').bind(id).run();
    await audit(env, user, 'student_delete', 'student', id, st.name);
    return ok({});
  }

  if (path === '/students/import' && method === 'POST') {
    if (!requireRole(user, 'edit')) return fail(403, '无权限');
    const b = await request.json();
    const rows = Array.isArray(b.rows) ? b.rows : [];
    if (!rows.length) return fail(400, '没有可导入的数据');
    const stmts = [];
    const ts = nowISO();
    let skipped = 0;
    for (const r of rows) {
      if (!r.no || !r.name) { skipped++; continue; }
      const dup = await env.DB.prepare('SELECT id FROM students WHERE no = ?').bind(String(r.no).trim()).first();
      if (dup) { skipped++; continue; }
      stmts.push(env.DB.prepare(
        `INSERT INTO students (no, name, gender, birth, enroll_date, status, cadre, note, sort_no, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,0,?,?)`
      ).bind(String(r.no).trim(), String(r.name).trim(), r.gender || '', r.birth || '', r.enrollDate || '', r.status || '在读', r.cadre || '', r.note || '', ts, ts));
    }
    if (stmts.length) await env.DB.batch(stmts);
    await audit(env, user, 'student_import', 'student', '', '导入 ' + stmts.length + ' 条，跳过 ' + skipped + ' 条');
    return ok({ imported: stmts.length, skipped });
  }

  if (path === '/students/export' && method === 'GET') {
    const rows = (await env.DB.prepare('SELECT * FROM students ORDER BY sort_no, no').all()).results;
    const csv = toCSV(rows);
    return new Response('\ufeff' + csv, {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="students.csv"' }
    });
  }

  /* ---------- 成绩 ---------- */
  if (path === '/scores' && method === 'GET') {
    const termId = Number(url.searchParams.get('term')) || 0;
    const st = await env.DB.prepare(
      `SELECT s.id, s.no, s.name, s.gender, s.status, s.cadre,
              COALESCE(SUM(CASE WHEN r.voided = 0 THEN r.delta END), 0) AS sum_delta,
              COUNT(CASE WHEN r.voided = 0 THEN 1 END) AS rec_count
       FROM students s
       LEFT JOIN records r ON r.student_id = s.id AND r.term_id = ?
       WHERE s.status = '在读'
       GROUP BY s.id ORDER BY s.sort_no, s.no`
    ).bind(termId).all();
    const today = todayStr();
    const todayRows = (await env.DB.prepare(
      `SELECT student_id, SUM(delta) AS d FROM records WHERE term_id = ? AND occur_date = ? AND voided = 0 GROUP BY student_id`
    ).bind(termId, today).all()).results;
    const todayMap = {};
    todayRows.forEach(r => { todayMap[r.student_id] = r.d; });
    const initial = Number((await env.DB.prepare("SELECT value FROM settings WHERE key = 'initial_score'").first() || {}).value || 100);
    return ok({
      initial,
      students: st.results.map(s => ({
        ...s,
        score: initial + s.sum_delta,
        todayDelta: todayMap[s.id] || 0
      }))
    });
  }

  /* ---------- 项目 ---------- */
  if (path === '/items' && method === 'GET') {
    const items = (await env.DB.prepare('SELECT * FROM items ORDER BY sort_no').all()).results;
    return ok({ items });
  }

  if (path === '/items' && method === 'POST') {
    if (!requireRole(user, 'admin')) return fail(403, '仅主账号可新增考核项目');
    const b = await request.json();
    if (!b.name || !b.categoryId) return fail(400, '项目名称与分类必填');
    const ts = nowISO();
    const res = await env.DB.prepare(
      `INSERT INTO items (category_id, name, group_name, direction, value_type, score, min_score, max_score, default_score, tiers, unit, owner, evidence_required, max_students, dedupe, group_only, sort_no, active, updated_by, updated_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)`
    ).bind(b.categoryId, b.name.trim(), b.groupName || '', b.direction || (b.score < 0 ? 'sub' : 'add'),
      b.valueType || 'fixed', Number(b.score) || 0, b.minScore ?? null, b.maxScore ?? null, b.defaultScore ?? null,
      b.tiers ? JSON.stringify(b.tiers) : null, b.unit || '', b.owner || '', b.evidenceRequired ? 1 : 0,
      b.maxStudents ?? null, b.dedupe ? 1 : 0, b.groupOnly ? 1 : 0, 9999, user.id, ts, ts).run();
    await audit(env, user, 'item_create', 'item', res.meta.last_row_id, b.name);
    return ok({ id: res.meta.last_row_id });
  }

  if (/^\/items\/\d+$/.test(path) && method === 'PATCH') {
    const id = Number(path.split('/')[2]);
    const b = await request.json();
    const before = await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(id).first();
    if (!before) return fail(404, '项目不存在');
    const scoreFields = ['score', 'minScore', 'maxScore', 'defaultScore', 'tiers', 'valueType'];
    const wantsScoreChange = scoreFields.some(k => b[k] !== undefined);
    if (wantsScoreChange && !(user.role === 'admin' || (requireRole(user, 'edit') && user.can_edit_score))) {
      return fail(403, '分值修改需要「可修改分值」权限');
    }
    if (!requireRole(user, 'edit')) return fail(403, '无权限');
    const tiers = b.tiers !== undefined ? (b.tiers ? JSON.stringify(b.tiers) : null) : before.tiers;
    await env.DB.prepare(
      `UPDATE items SET name=?, group_name=?, direction=?, value_type=?, score=?, min_score=?, max_score=?, default_score=?,
       tiers=?, unit=?, owner=?, evidence_required=?, max_students=?, dedupe=?, group_only=?, active=?, updated_by=?, updated_at=? WHERE id=?`
    ).bind(
      b.name ?? before.name, b.groupName ?? before.group_name, b.direction ?? before.direction,
      b.valueType ?? before.value_type, b.score ?? before.score, b.minScore ?? before.min_score,
      b.maxScore ?? before.max_score, b.defaultScore ?? before.default_score, tiers,
      b.unit ?? before.unit, b.owner ?? before.owner,
      b.evidenceRequired !== undefined ? (b.evidenceRequired ? 1 : 0) : before.evidence_required,
      b.maxStudents !== undefined ? b.maxStudents : before.max_students,
      b.dedupe !== undefined ? (b.dedupe ? 1 : 0) : before.dedupe,
      b.groupOnly !== undefined ? (b.groupOnly ? 1 : 0) : before.group_only,
      b.active !== undefined ? (b.active ? 1 : 0) : before.active,
      user.id, nowISO(), id
    ).run();
    await audit(env, user, 'item_update', 'item', id, JSON.stringify({ before: before.score, after: b.score, name: before.name }));
    return ok({ id });
  }

  if (/^\/items\/\d+\/stats$/.test(path) && method === 'GET') {
    const id = Number(path.split('/')[2]);
    const termId = Number(url.searchParams.get('term')) || 0;
    const rows = (await env.DB.prepare(
      `SELECT s.no, s.name, s.id, COUNT(*) AS cnt, SUM(r.delta) AS total, MAX(r.occur_date) AS last
       FROM records r JOIN students s ON s.id = r.student_id
       WHERE r.item_id = ? AND r.term_id = ? AND r.voided = 0
       GROUP BY s.id ORDER BY cnt DESC, s.no`
    ).bind(id, termId).all()).results;
    const item = await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(id).first();
    return ok({ item, rows });
  }

  /* ---------- 记录 ---------- */
  if (path === '/records' && method === 'GET') {
    const studentId = Number(url.searchParams.get('student')) || 0;
    const termId = Number(url.searchParams.get('term')) || 0;
    const itemId = Number(url.searchParams.get('item')) || 0;
    let sql = `SELECT r.* FROM records r WHERE r.term_id = ? AND r.voided = 0`;
    const binds = [termId];
    if (studentId) { sql += ' AND r.student_id = ?'; binds.push(studentId); }
    if (itemId) { sql += ' AND r.item_id = ?'; binds.push(itemId); }
    sql += ' ORDER BY r.occur_date DESC, r.id DESC';
    const rows = (await env.DB.prepare(sql).bind(...binds).all()).results;
    return ok({ records: rows });
  }

  if (path === '/records' && method === 'POST') {
    if (!requireRole(user, 'entry')) return fail(403, '只读账号不能录入');
    const b = await request.json();
    const list = Array.isArray(b.records) ? b.records : [];
    if (!list.length) return fail(400, '没有待提交的记录');
    const termId = Number(b.termId) || 0;
    const term = await env.DB.prepare('SELECT * FROM terms WHERE id = ?').bind(termId).first();
    if (!term) return fail(400, '学期不存在');
    const eventId = b.eventId || ('ev' + Date.now() + randomHex(4));
    const ts = nowISO();
    const stmts = [];
    const created = [];
    const students = (await env.DB.prepare('SELECT id, name, cadre FROM students').all()).results;
    const sMap = {};
    students.forEach(s => { sMap[s.id] = s; });
    const catRows = (await env.DB.prepare('SELECT id, name FROM categories').all()).results;
    const catMap = {};
    catRows.forEach(c => { catMap[c.id] = c.name; });
    let skipped = 0;

    for (const r of list) {
      const student = sMap[Number(r.studentId)];
      if (!student) continue;
      const item = await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(Number(r.itemId)).first();
      if (!item) continue;
      const { delta } = itemDelta(item, r, user);
      const qty = Math.max(1, Number(r.quantity) || 1);
      let finalDelta = delta * qty;
      if (b.applyCadreMultiplier && finalDelta < 0 && student.cadre) finalDelta = finalDelta * 2;
      if (item.dedupe) {
        const ex = await env.DB.prepare('SELECT id FROM records WHERE student_id = ? AND term_id = ? AND item_id = ? AND voided = 0')
          .bind(student.id, termId, item.id).first();
        if (ex) { skipped++; continue; }
      }
      stmts.push(env.DB.prepare(
        `INSERT INTO records (event_id, student_id, term_id, item_id, item_name, item_cat, delta, quantity, occur_date, remark, evidence_text, media_key, recorder_id, recorder_name, created_at, voided)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`
      ).bind(eventId, student.id, termId, item.id, item.name, catMap[item.category_id] || '', finalDelta, qty,
        r.occurDate || todayStr(), r.remark || '', r.evidenceText || '', r.mediaKey || '', user.id, user.display_name, ts));
      created.push({ studentId: student.id, delta: finalDelta, itemId: item.id, itemName: item.name, occurDate: r.occurDate || todayStr() });
    }
    if (!stmts.length) return fail(400, '记录数据无效');
    await env.DB.batch(stmts);
    await audit(env, user, 'record_create', 'record', eventId, '新增 ' + stmts.length + ' 条记录');

    // 整改台账：单次扣≥10 自动生成罚抄任务
    const tasks = created.filter(c => c.delta <= -10).map(c => ({ ...c, studentName: sMap[c.studentId].name }));
    if (tasks.length) {
      const tStmts = tasks.map(t => env.DB.prepare(
        `INSERT INTO rectifications (student_id, record_id, type, title, status, created_at, created_by)
         VALUES (?,NULL,'copy',?,'pending',?,?)`
      ).bind(t.studentId, '单次扣 ' + Math.abs(t.delta) + ' 分 → 罚抄班规 1 次并通过 90 分笔试（' + t.itemName + '）', ts, user.id));
      await env.DB.batch(tStmts);
    }
    return ok({ eventId, count: stmts.length, skipped, rectifications: tasks.length });
  }

  if (/^\/records\/\d+\/void$/.test(path) && method === 'POST') {
    if (!requireRole(user, 'edit')) return fail(403, '无权限');
    const id = Number(path.split('/')[2]);
    const b = await request.json();
    const rec = await env.DB.prepare('SELECT * FROM records WHERE id = ?').bind(id).first();
    if (!rec) return fail(404, '记录不存在');
    await env.DB.prepare('UPDATE records SET voided = 1, voided_by = ?, voided_reason = ? WHERE id = ?')
      .bind(user.id, b.reason || '作废', id).run();
    await audit(env, user, 'record_void', 'record', id, rec.item_name + ' ' + rec.delta);
    return ok({});
  }

  /* ---------- 佐证上传 ---------- */
  if (path === '/upload' && method === 'POST') {
    if (!requireRole(user, 'entry')) return fail(403, '无权限');
    if (!env.BUCKET) return fail(501, '未绑定 R2 存储桶，暂不支持图片上传');
    const form = await request.formData();
    const file = form.get('file');
    if (!file) return fail(400, '没有文件');
    const size = file.size || 0;
    if (size > 5 * 1024 * 1024) return fail(413, '图片不能超过 5MB');
    const name = (file.name || 'image').replace(/[^\w.\-]/g, '_');
    const key = `evidence/${new Date().getFullYear()}/${Date.now()}_${randomHex(5)}_${name}`;
    await env.BUCKET.put(key, await file.arrayBuffer(), {
      httpMetadata: { contentType: file.type || 'image/jpeg' }
    });
    return ok({ key, url: '/api/file/' + encodeURIComponent(key) });
  }

  if (path.startsWith('/file/') && method === 'GET') {
    if (!env.BUCKET) return fail(501, '未绑定 R2');
    const key = decodeURIComponent(path.slice('/file/'.length));
    const obj = await env.BUCKET.get(key);
    if (!obj) return fail(404, '文件不存在');
    return new Response(obj.body, {
      headers: {
        'content-type': obj.httpMetadata?.contentType || 'image/jpeg',
        'cache-control': 'private, max-age=86400'
      }
    });
  }

  /* ---------- 学期 ---------- */
  if (path === '/terms' && method === 'GET') {
    const terms = (await env.DB.prepare('SELECT * FROM terms ORDER BY academic_year DESC, term_index DESC').all()).results;
    return ok({ terms: terms.map(t => ({ ...t, isCurrent: !!t.is_current })) });
  }

  if (path === '/terms' && method === 'POST') {
    if (!requireRole(user, 'admin')) return fail(403, '仅主账号可新增学期');
    const b = await request.json();
    if (!b.academicYear || !b.termIndex) return fail(400, '学年与学期必填');
    const name = `${b.academicYear}学年 ${b.termIndex === 1 ? '上学期' : '下学期'}`;
    const dup = await env.DB.prepare('SELECT id FROM terms WHERE academic_year = ? AND term_index = ?')
      .bind(b.academicYear, b.termIndex).first();
    if (dup) return fail(409, '该学期已存在');
    const y0 = Number(String(b.academicYear).slice(0, 4)) || new Date().getFullYear();
    const idx = Number(b.termIndex);
    const start = b.startDate || (idx === 1 ? `${y0}-09-01` : `${y0 + 1}-02-01`);
    const end = b.endDate || (idx === 1 ? `${y0 + 1}-01-20` : `${y0 + 1}-07-10`);
    const res = await env.DB.prepare(
      'INSERT INTO terms (academic_year, term_index, name, start_date, end_date, is_current, created_at) VALUES (?,?,?,?,?,0,?)'
    ).bind(b.academicYear, idx, name, start, end, nowISO()).run();
    await audit(env, user, 'term_create', 'term', res.meta.last_row_id, name);
    return ok({ id: res.meta.last_row_id });
  }

  if (/^\/terms\/\d+\/activate$/.test(path) && method === 'POST') {
    if (!requireRole(user, 'admin')) return fail(403, '仅主账号可切换学期');
    const id = Number(path.split('/')[2]);
    const t = await env.DB.prepare('SELECT * FROM terms WHERE id = ?').bind(id).first();
    if (!t) return fail(404, '学期不存在');
    const cur = await env.DB.prepare('SELECT * FROM terms WHERE is_current = 1').first();
    await env.DB.batch([
      env.DB.prepare('UPDATE terms SET is_current = 0').bind(),
      env.DB.prepare('UPDATE terms SET is_current = 1 WHERE id = ?').bind(id)
    ]);
    await audit(env, user, 'term_activate', 'term', id, t.name);
    // 只有往更晚的学期切时才结转未完成的服务次数
    let carried = 0;
    if (cur && cur.id !== id && t.start_date && cur.start_date && t.start_date > cur.start_date) {
      carried = await carryForward(env, cur.id, id, user);
      if (carried) await audit(env, user, 'service_carry', 'service', id, `从 ${cur.name} 结转 ${carried} 人`);
    }
    return ok({ carried });
  }

  /* ---------- 账号 ---------- */
  if (path === '/users' && method === 'GET') {
    if (!requireRole(user, 'admin')) return fail(403, '仅主账号可查看');
    const rows = (await env.DB.prepare('SELECT id, username, display_name, role, can_edit_score, status, created_at FROM users ORDER BY id').all()).results;
    return ok({ users: rows.map(u => ({ ...u, canEditScore: !!u.can_edit_score })) });
  }

  if (path === '/users' && method === 'POST') {
    if (!requireRole(user, 'admin')) return fail(403, '仅主账号可新建账号');
    const b = await request.json();
    if (!b.username || !b.password || b.password.length < 6) return fail(400, '账号必填，密码至少 6 位');
    const dup = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(b.username.trim()).first();
    if (dup) return fail(409, '账号已存在');
    const salt = randomHex(16);
    const hash = await pbkdf2(b.password, salt);
    const res = await env.DB.prepare(
      'INSERT INTO users (username, display_name, role, can_edit_score, pwd_hash, pwd_salt, status, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?)'
    ).bind(b.username.trim(), (b.displayName || b.username).trim(), b.role || 'read', b.canEditScore ? 1 : 0, hash, salt, 'active', nowISO(), user.id).run();
    await audit(env, user, 'user_create', 'user', res.meta.last_row_id, b.username + '/' + (b.role || 'read'));
    return ok({ id: res.meta.last_row_id });
  }

  if (/^\/users\/\d+$/.test(path) && method === 'PATCH') {
    if (!requireRole(user, 'admin')) return fail(403, '仅主账号可修改账号');
    const id = Number(path.split('/')[2]);
    const b = await request.json();
    const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    if (!target) return fail(404, '账号不存在');
    if (target.role === 'admin' && b.role && b.role !== 'admin') return fail(403, '主账号不能被降级');
    let pwdHash = target.pwd_hash, pwdSalt = target.pwd_salt;
    if (b.password) {
      if (b.password.length < 6) return fail(400, '密码至少 6 位');
      pwdSalt = randomHex(16);
      pwdHash = await pbkdf2(b.password, pwdSalt);
    }
    await env.DB.prepare(
      'UPDATE users SET display_name=?, role=?, can_edit_score=?, status=?, pwd_hash=?, pwd_salt=? WHERE id=?'
    ).bind(b.displayName ?? target.display_name, b.role ?? target.role,
      b.canEditScore !== undefined ? (b.canEditScore ? 1 : 0) : target.can_edit_score,
      b.status ?? target.status, pwdHash, pwdSalt, id).run();
    await audit(env, user, 'user_update', 'user', id, target.username + ' → ' + (b.role || target.role));
    return ok({});
  }

  /* ---------- 学期评语 ---------- */
  if (path === '/comments' && method === 'GET') {
    const termId = Number(url.searchParams.get('term')) || 0;
    const rows = (await env.DB.prepare(
      `SELECT c.student_id, c.content, c.source, c.updated_at, u.display_name AS updated_name
       FROM comments c LEFT JOIN users u ON u.id = c.updated_by
       WHERE c.term_id = ?`
    ).bind(termId).all()).results;
    return ok({ comments: rows });
  }

  if (path === '/comments' && method === 'PUT') {
    if (!requireRole(user, 'edit')) return fail(403, '只读账号不能写评语');
    const b = await request.json();
    const termId = Number(b.term_id) || 0;
    const studentId = Number(b.student_id) || 0;
    if (!termId || !studentId) return fail(400, '缺少学期或学生');
    const content = String(b.content == null ? '' : b.content).trim();
    if (content.length > 2000) return fail(400, '评语过长（上限 2000 字）');
    if (!content) return fail(400, '评语不能为空');
    const st = await env.DB.prepare('SELECT id FROM students WHERE id = ?').bind(studentId).first();
    if (!st) return fail(404, '学生不存在');
    await env.DB.prepare(
      `INSERT INTO comments (term_id, student_id, content, source, updated_by, updated_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(term_id, student_id) DO UPDATE SET
         content = excluded.content, source = excluded.source,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).bind(termId, studentId, content, String(b.source || 'manual'), user.id, nowISO()).run();
    await audit(env, user, 'comment_save', 'comment', studentId, content.slice(0, 60));
    return ok({ student_id: studentId, content });
  }

  if (path === '/comments/batch' && method === 'POST') {
    if (!requireRole(user, 'edit')) return fail(403, '无权限');
    const b = await request.json();
    const termId = Number(b.term_id) || 0;
    const rows = Array.isArray(b.rows) ? b.rows.filter(r => r && r.student_id && String(r.content || '').trim()) : [];
    if (!termId || !rows.length) return fail(400, '没有可保存的评语');
    if (rows.length > 200) return fail(400, '一次最多 200 条');
    const ts = nowISO();
    const stmts = rows.map(r => env.DB.prepare(
      `INSERT INTO comments (term_id, student_id, content, source, updated_by, updated_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(term_id, student_id) DO UPDATE SET
         content = excluded.content, source = excluded.source,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).bind(termId, Number(r.student_id), String(r.content).trim().slice(0, 2000),
      String(r.source || 'auto'), user.id, ts));
    await env.DB.batch(stmts);
    await audit(env, user, 'comment_batch', 'comment', termId, rows.length + ' 条');
    return ok({ saved: rows.length });
  }


  /* ---------- 公共服务 ---------- */
  /* ---------- 家长查询码管理 ---------- */
  if (path === '/parent-links' && method === 'GET'){
    if (!requireRole(user, 'edit')) return fail(403, '无权限');
    const rows = (await env.DB.prepare(
      `SELECT s.id AS student_id, s.no, s.name, p.token, p.active, p.created_at
       FROM students s LEFT JOIN parent_tokens p ON p.student_id = s.id
       ORDER BY s.sort_no, s.id`
    ).bind().all()).results;
    return ok({ links: rows.map(r => ({ student_id: r.student_id, no: r.no, name: r.name,
      token: r.token || '', active: r.active ? 1 : 0, created_at: r.created_at || '' })) });
  }

  if (path === '/parent-links/generate' && method === 'POST'){
    if (!requireRole(user, 'edit')) return fail(403, '无权限');
    const b = await request.json();
    const only = Number(b.studentId) || 0;
    const force = !!b.force;
    const students = only
      ? (await env.DB.prepare('SELECT id, name FROM students WHERE id = ?').bind(only).all()).results
      : (await env.DB.prepare("SELECT id, name FROM students WHERE status = '在读'").bind().all()).results;
    if (!students.length) return fail(400, '没有可生成的学生');
    const ts = nowISO();
    const out = [];
    for (const st of students){
      const ex = await env.DB.prepare('SELECT token, active FROM parent_tokens WHERE student_id = ?').bind(st.id).first();
      if (ex && ex.active && !force){ out.push({ student_id: st.id, name: st.name, token: ex.token, created: 0 }); continue; }
      const token = randomHex(24);
      await env.DB.prepare(
        `INSERT INTO parent_tokens (student_id, token, active, created_at, created_by)
         VALUES (?,?,1,?,?)
         ON CONFLICT(student_id) DO UPDATE SET token = excluded.token, active = 1,
           created_at = excluded.created_at, created_by = excluded.created_by`
      ).bind(st.id, token, ts, user.id).run();
      out.push({ student_id: st.id, name: st.name, token, created: 1 });
    }
    await audit(env, user, 'parent_link_generate', 'parent', only || 'all', `生成 ${out.filter(o => o.created).length} 个查询码`);
    return ok({ links: out });
  }

  if (path === '/parent-links/revoke' && method === 'POST'){
    if (!requireRole(user, 'edit')) return fail(403, '无权限');
    const b = await request.json();
    const sid = Number(b.studentId) || 0;
    if (!sid) return fail(400, '缺少学生');
    await env.DB.prepare('UPDATE parent_tokens SET active = 0 WHERE student_id = ?').bind(sid).run();
    await audit(env, user, 'parent_link_revoke', 'parent', sid, '停用查询码');
    return ok({});
  }

  if (path === '/services' && method === 'GET') {
    const termId = Number(url.searchParams.get('term')) || 0;
    if (!termId) return fail(400, '缺少学期');
    const { cfg, rows } = await serviceSummary(env, termId);
    return ok({ start: cfg.start, ratio: cfg.ratio, alert: cfg.alert, rows });
  }

  if (path === '/service-logs' && method === 'GET') {
    const termId = Number(url.searchParams.get('term')) || 0;
    const logs = (await env.DB.prepare(
      `SELECT l.id, l.term_id, l.student_id, l.count, l.served_at, l.place, l.content, l.hours, l.note,
              l.verifier_name, l.created_at, l.voided, l.voided_reason,
              s.name AS student_name, s.no AS student_no, u.display_name AS creator_name
       FROM service_logs l
       LEFT JOIN students s ON s.id = l.student_id
       LEFT JOIN users u ON u.id = l.created_by
       WHERE l.term_id = ? ORDER BY l.served_at DESC, l.id DESC`
    ).bind(termId).all()).results;
    return ok({ logs });
  }

  if (path === '/service-logs' && method === 'POST') {
    if (!requireRole(user, 'entry')) return fail(403, '只读账号不能登记');
    const b = await request.json();
    // 前端历史版本只传 term / studentId，这里三种写法都认，避免再出现「缺少学生或学期」
    const studentId = Number(b.student_id ?? b.studentId ?? 0) || 0;
    const termId = Number(b.term_id ?? b.termId ?? b.term ?? 0) || 0;
    const count = Math.round(Number(b.count) || 1);
    if (!studentId || !termId) return fail(400, '缺少学生或学期');
    if (count < 1 || count > 5) return fail(400, '单次登记 1–5 次');
    const content = String(b.content || '').trim();
    if (!content) return fail(400, '请填写服务内容');
    if (content.length > 200) return fail(400, '服务内容过长');
    const servedAt = String(b.served_at || '').trim() || todayStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(servedAt)) return fail(400, '日期格式应为 YYYY-MM-DD');
    const st = await env.DB.prepare('SELECT id, name FROM students WHERE id = ?').bind(studentId).first();
    if (!st) return fail(404, '学生不存在');
    const link = await env.DB.prepare('SELECT student_id FROM user_student_links WHERE user_id = ?').bind(user.id).first();
    if (link && Number(link.student_id) === studentId) return fail(403, '班干部不能给自己登记，请找老师或另一名班干部核销');
    await env.DB.prepare(
      `INSERT INTO service_logs (term_id, student_id, count, served_at, place, content, hours, note, verifier_name, created_by, created_at, voided)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,0)`
    ).bind(termId, studentId, count, servedAt, String(b.place || '').slice(0, 100), content,
      b.hours === '' || b.hours == null ? null : Number(b.hours),
      String(b.note || '').slice(0, 200), String(b.verifier_name || user.display_name).slice(0, 40),
      user.id, nowISO()).run();
    await audit(env, user, 'service_add', 'service', studentId, st.name + ' +' + count + ' 次');
    return ok({ saved: count });
  }

  if (path === '/service-logs/void' && method === 'POST') {
    if (!requireRole(user, 'edit')) return fail(403, '仅可修改及以上可作废');
    const b = await request.json();
    const id = Number(b.id) || 0;
    const reason = String(b.reason || '').trim();
    if (!id) return fail(400, '缺少记录');
    if (!reason) return fail(400, '作废必须填写理由');
    const log = await env.DB.prepare('SELECT * FROM service_logs WHERE id = ?').bind(id).first();
    if (!log) return fail(404, '记录不存在');
    if (log.voided) return fail(400, '该记录已作废');
    await env.DB.prepare('UPDATE service_logs SET voided = 1, voided_by = ?, voided_reason = ? WHERE id = ?')
      .bind(user.id, reason.slice(0, 100), id).run();
    await audit(env, user, 'service_void', 'service', id, reason.slice(0, 60));
    return ok({});
  }

  if (path === '/service-carry' && method === 'GET') {
    const termId = Number(url.searchParams.get('term')) || 0;
    const rows = (await env.DB.prepare('SELECT * FROM service_carry WHERE term_id = ?').bind(termId).all()).results;
    return ok({ carry: rows });
  }

  if (path === '/service-carry/roll' && method === 'POST') {
    if (!requireRole(user, 'admin')) return fail(403, '仅主账号可结转');
    const b = await request.json();
    const from = Number(b.from) || 0, to = Number(b.to) || 0;
    if (!from || !to || from === to) return fail(400, '学期参数不对');
    const n = await carryForward(env, from, to, user);
    await audit(env, user, 'service_carry', 'service', to, `从学期 ${from} 结转 ${n} 人`);
    return ok({ carried: n });
  }

  /* ---------- 审计 ---------- */
  if (path === '/audit' && method === 'GET') {
    const rows = (await env.DB.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200').all()).results;
    return ok({ logs: rows });
  }

  /* ---------- 设置 ---------- */
  if (path === '/settings' && method === 'GET') {
    const settings = {};
    (await env.DB.prepare('SELECT key, value FROM settings').all()).results.forEach(r => { settings[r.key] = r.value; });
    return ok({ settings });
  }

  if (path === '/settings' && method === 'PATCH') {
    if (!requireRole(user, 'admin')) return fail(403, '仅主账号可修改设置');
    const b = await request.json();
    const stmts = Object.entries(b).map(([k, v]) => env.DB.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, String(v)));
    await env.DB.batch(stmts);
    await audit(env, user, 'settings_update', 'settings', '', JSON.stringify(b));
    return ok({});
  }

  /* ---------- 整改台账 ---------- */
  if (path === '/rectifications' && method === 'GET') {
    const rows = (await env.DB.prepare(
      `SELECT r.*, s.name AS student_name FROM rectifications r LEFT JOIN students s ON s.id = r.student_id ORDER BY r.status, r.id DESC LIMIT 300`
    ).all()).results;
    return ok({ rectifications: rows });
  }

  if (path === '/rectifications/generate' && method === 'POST') {
    if (!requireRole(user, 'admin')) return fail(403, '仅主账号可生成整改任务');
    const b = await request.json();
    const termId = Number(b.termId) || 0;
    const recs = (await env.DB.prepare(
      `SELECT r.*, s.name AS sname FROM records r JOIN students s ON s.id = r.student_id
       WHERE r.term_id = ? AND r.voided = 0 AND r.delta < 0`
    ).bind(termId).all()).results;
    // 按学生汇总扣分：每扣 1 分义务劳动 1 天
    const agg = {};
    recs.forEach(r => {
      agg[r.student_id] = agg[r.student_id] || { name: r.sname, pts: 0, big: [] };
      agg[r.student_id].pts += Math.abs(r.delta);
      if (Math.abs(r.delta) >= 10) agg[r.student_id].big.push(r);
    });
    const existing = (await env.DB.prepare('SELECT title, student_id, type, status FROM rectifications').all()).results;
    const copyKeys = new Set(existing.filter(e => e.type === 'copy').map(e => e.student_id + '|' + e.title));
    const laborKeys = new Set(existing.filter(e => e.type === 'labor').map(e => e.student_id + '|' + e.title));
    const stmts = [];
    let created = 0;
    const ids = Object.keys(agg).map(Number);
    ids.forEach(id => {
      const a = agg[id];
      const labor = `本学期累计扣 ${a.pts} 分 → 义务劳动 ${a.pts} 天`;
      if (!laborKeys.has(id + '|' + labor)) {
        // 扣分总额变了：清掉旧待办，按新总额重建，避免重复累加
        stmts.push(env.DB.prepare("DELETE FROM rectifications WHERE student_id = ? AND type = 'labor' AND status = 'pending'").bind(id));
        stmts.push(env.DB.prepare(`INSERT INTO rectifications (student_id, record_id, type, title, status, created_at, created_by) VALUES (?,NULL,'labor',?,'pending',?,?)`)
          .bind(id, labor, nowISO(), user.id));
        created++;
      }
      a.big.forEach(r => {
        const pts = Math.abs(r.delta);
        const copy = `单次扣 ${pts} 分 → 罚抄班规 1 次并通过 90 分笔试（${r.item_name}）`;
        if (!copyKeys.has(id + '|' + copy)) {
          stmts.push(env.DB.prepare(`INSERT INTO rectifications (student_id, record_id, type, title, status, created_at, created_by) VALUES (?,?,'copy',?,'pending',?,?)`)
            .bind(id, r.id, copy, nowISO(), user.id));
          copyKeys.add(id + '|' + copy); created++;
        }
      });
    });
    if (stmts.length) await env.DB.batch(stmts);
    return ok({ created, students: ids.length });
  }

  if (/^\/rectifications\/\d+$/.test(path) && method === 'PATCH') {
    if (!requireRole(user, 'edit')) return fail(403, '无权限');
    const id = Number(path.split('/')[2]);
    const b = await request.json();
    await env.DB.prepare('UPDATE rectifications SET status = ?, note = ?, done_at = ? WHERE id = ?')
      .bind(b.status || 'done', b.note ?? '', b.status === 'done' ? nowISO() : null, id).run();
    return ok({});
  }

  return fail(404, '接口不存在：' + method + ' ' + path);
}

/* ============================ 辅助 ============================ */

async function serviceConfig(env){
  const rows = (await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('service_start_date','service_ratio','service_alert')").all()).results;
  const m = {};
  rows.forEach(r => { m[r.key] = r.value; });
  return {
    start: m.service_start_date || '',
    ratio: Math.max(1, Number(m.service_ratio) || 1),
    alert: Math.max(1, Number(m.service_alert) || 5)
  };
}

async function serviceSummary(env, termId){
  const cfg = await serviceConfig(env);
  const pts = (await env.DB.prepare(
    `SELECT student_id, SUM(-delta) AS pts FROM records
     WHERE term_id = ? AND voided = 0 AND delta < 0` + (cfg.start ? ' AND occur_date >= ?' : '') +
    ' GROUP BY student_id'
  ).bind(...(cfg.start ? [termId, cfg.start] : [termId])).all()).results;
  const done = (await env.DB.prepare(
    'SELECT student_id, SUM(count) AS n FROM service_logs WHERE term_id = ? AND voided = 0 GROUP BY student_id'
  ).bind(termId).all()).results;
  const carry = (await env.DB.prepare('SELECT student_id, count FROM service_carry WHERE term_id = ?').bind(termId).all()).results;
  const map = {};
  const at = id => (map[id] = map[id] || { student_id: id, pts: 0, owed: 0, done: 0, carry: 0, remaining: 0, extra: 0 });
  pts.forEach(r => { at(r.student_id).pts = Number(r.pts) || 0; });
  carry.forEach(r => { at(r.student_id).carry = Number(r.count) || 0; });
  done.forEach(r => { at(r.student_id).done = Number(r.n) || 0; });
  Object.keys(map).forEach(k => {
    const o = map[k];
    o.owed = Math.ceil(o.pts / cfg.ratio);
    const need = o.owed + o.carry;
    o.remaining = Math.max(0, need - o.done);
    o.extra = Math.max(0, o.done - need);
  });
  return { cfg, rows: Object.values(map) };
}

async function carryForward(env, fromId, toId, user){
  const { rows } = await serviceSummary(env, fromId);
  const list = rows.filter(o => o.remaining > 0);
  if (!list.length) return 0;
  const ts = nowISO();
  const stmts = list.map(o => env.DB.prepare(
    `INSERT INTO service_carry (term_id, student_id, count, from_term_id, created_at, created_by)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(term_id, student_id) DO UPDATE SET
       count = excluded.count, from_term_id = excluded.from_term_id,
       created_at = excluded.created_at, created_by = excluded.created_by`
  ).bind(toId, o.student_id, o.remaining, fromId, ts, user ? user.id : null));
  await env.DB.batch(stmts);
  return list.length;
}

async function audit(env, user, action, entity, entityId, detail) {
  await env.DB.prepare('INSERT INTO audit_logs (user_id, user_name, action, entity, entity_id, detail, created_at) VALUES (?,?,?,?,?,?,?)')
    .bind(user.id, user.display_name, action, entity, String(entityId || ''), String(detail || ''), nowISO()).run();
}

function toCSV(rows) {
  const head = ['学号', '姓名', '性别', '出生年月', '入学日期', '状态', '身份', '备注'];
  const lines = [head.join(',')];
  rows.forEach(s => {
    const cells = [s.no, s.name, s.gender, s.birth, s.enroll_date, s.status, s.cadre, s.note].map(v => {
      const str = String(v == null ? '' : v);
      return /[",\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
    });
    lines.push(cells.join(','));
  });
  return lines.join('\n');
}
