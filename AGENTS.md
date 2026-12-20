<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Repository & Deployment Notes

Before pushing, changing dependencies/deploy scripts, or touching the live server (`121.41.230.183`), read [docs/repo-and-deploy.md](docs/repo-and-deploy.md).
Key rules: push only to `hicomu1` (`main`), keep `package-lock.json` and `scripts/deploy.sh` untracked/gitignored (AI Studio compatibility), do **not** promote the live server unless explicitly asked, and always check `free -m` + limit Node memory before running `next build` on the server.

## UI & Copy Rules

- **严禁使用 Emoji**（如笑脸、信封、动物等彩色表情符号永远不要出现在界面文案、图标、按钮、通知、插件输出或后端生成的数据中）。基础排版/方向符号（如 `←`、`→`、`×`、`+`、`·`）不属于 emoji，可正常使用。需要图标时请使用简洁的 SVG 线条图标或纯文字。
