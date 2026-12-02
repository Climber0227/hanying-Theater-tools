// 轮询 GitHub 上 Vercel 的部署状态，直到 success/failure 或超时
const sha = process.argv[2] || '5006d34';
const url = `https://api.github.com/repos/Climber0227/hanying-Theater-tools/commits/${sha}/statuses`;

async function once() {
    const res = await fetch(url, { headers: { 'User-Agent': 'deploy-poll' } });
    const list = await res.json();
    if (!Array.isArray(list)) return null;
    const v = list.find(s => /vercel/i.test(s.target_url || '') || /vercel/i.test(s.context || ''));
    return v || null;
}

const deadline = Date.now() + 8 * 60 * 1000;
let last = '';
while (Date.now() < deadline) {
    const s = await once();
    const line = s ? `${s.state} | ${s.description || ''} | ${s.target_url}` : 'no vercel status yet';
    if (line !== last) {
        console.log(new Date().toISOString().slice(11, 19), line);
        last = line;
    }
    if (s && ['success', 'failure', 'error'].includes(s.state) && !/deploying|pending/i.test(s.description || '')) break;
    await new Promise(r => setTimeout(r, 10000));
}
