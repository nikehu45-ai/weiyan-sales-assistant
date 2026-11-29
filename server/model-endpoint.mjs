export function endpoint(baseUrl) {
  let url; try { url = new URL(baseUrl); } catch { throw new Error('模型服务地址无效'); }
  if (url.username || url.password || url.search || url.hash) throw new Error('服务地址不能包含凭据、查询参数或片段');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    throw new Error('远程模型服务必须使用 HTTPS');
  const base = url.toString().replace(/\/+$/, '');
  return base.endsWith('/chat/completions') ? base : base + '/chat/completions';
}

