// Chạy lúc Vercel dựng trang: ghi tên repo GitHub vào public/js/repo.js để nút tải Trợ lý trỏ đúng mục Releases.
import fs from 'node:fs';
import { execSync } from 'node:child_process';

let repo = process.env.VERCEL_GIT_REPO_OWNER && process.env.VERCEL_GIT_REPO_SLUG ? `${process.env.VERCEL_GIT_REPO_OWNER}/${process.env.VERCEL_GIT_REPO_SLUG}` : '';
if (!repo) { try { repo = execSync('git remote get-url origin', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().match(/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\s*$/)?.[1] ?? ''; } catch { /* không có git */ } }
fs.writeFileSync(new URL('../public/js/repo.js', import.meta.url), `// Tự sinh bởi scripts/repo.mjs\nexport const REPO = ${JSON.stringify(repo)};\n`);
console.log('Repo cho nút tải Trợ lý:', repo || '(chưa có)');
