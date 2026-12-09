// Cloudflare Worker 入口（新版 Git 构建 / wrangler deploy 使用）
// 作用：/api/* 交给 functions/api/[[route]].js 处理，其余请求交给静态资源
import { onRequest } from './functions/api/[[route]].js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return onRequest({ request, env, ctx });
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  }
};
//（注：内容由AI生成）
