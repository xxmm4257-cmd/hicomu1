# 仓库切换与线上部署备忘（给后续 AI）

> 在进行 `git push`、修改依赖/部署脚本、或操作线上服务器前请先读完本文。

## 1. 仓库与分支现状

- **当前开发主仓库**：`hicomu1` → `git@github.com:xxmm4257-cmd/hicomu1.git`（已通过 SSH key 授权，用于与 **AI Studio** 打通）。
  - 本地 `main` 已跟踪 `hicomu1/main`，推送统一用 `git push hicomu1 main`。
- **历史/旧 remote**：
  - 本地仍保留 `github`（`https://github.com/zwh-study/hicomu.git`）和 `other`（`/Users/harveyzheng/hicomu`）。**不要误推到 `github` 或 `other`**。
  - 服务器 `/root/hicomu` 的 `origin` 已改为 `https://github.com/xxmm4257-cmd/hicomu1.git`，旧地址保留在 `old-origin`。
- **备份分支**：本地和服务器都保留了 `backup-pre-hicomu1-20261213` 分支，随时可查或回滚（服务器对应原线上稳定提交 `e3e2854`）。

## 2. `.gitignore` 中的部署文件（方案 A）

为了保证 AI Studio 拉取/推送时不受干扰，以下两个文件已取消 Git 跟踪并写入 [`.gitignore`](../.gitignore)：

- `package-lock.json`
- `scripts/deploy.sh`

**重要影响（开发与部署时务必注意）：**

1. **不要把这两个文件重新 `git add` 进 `hicomu1`**，否则会破坏与 AI Studio 的同步。
2. **新增/升级 npm 依赖时**：`package-lock.json` 不会随 Git 同步到服务器；上线时需在服务器手动执行 `npm install`（`deploy.sh` 里的 `npm ci` 只检测 `package-lock.json` 变化）。
3. **修改部署脚本时**：`scripts/deploy.sh` 的改动不会随 Git 同步，需手动同步到服务器并确保有执行权限（`chmod +x scripts/deploy.sh`）。

## 3. 线上服务器 `121.41.230.183` 状态与安全红线

- **SSH**：`sshserver` 不是真实的主机别名，仅代指这台服务器。连接时直接使用 `ssh root@121.41.230.183`。
- **项目目录**：`/root/hicomu`（端口 `3000`）。
- **运行时数据（严禁触碰）**：`/root/hicomu/data/` 和 `.env.local` 均不被 Git 跟踪，切换或回滚时不得删除或覆盖。
- **当前线上版本**：**仍停留在稳定版本 `e3e2854`**，`hicomu1` 上是开发版本。**除非用户明确要求上线，否则不要把服务器推进到 `hicomu1/main`。**

### 内存与构建红线（发生过卡死事故）

服务器为 3.5 GB 物理内存 + 2 GB `/swapfile`，同时常驻 Java（`server.jar` / `bungee.jar`）与 Docker 等进程。2026-12-13 曾因残留旧 `next-server` / `trae-cn-server` 占用内存，直接跑 Turbopack `next build` 触发云盘 swap 抖动（CPU 100%、内存 97.16%，连 SSH banner 都超时），最终只能阿里云控制台强制重启。

**因此在服务器上执行构建前必须：**

1. 先查内存与进程：
   ```bash
   free -m && swapon --show && ps aux --sort=-%mem | head -n 15
   ```
   确认没有残留孤儿 `next-server` 或占用过高的临时进程，可用内存尽量留足（建议 ≥ 2 GB）。
2. 构建时**必须使用 `--webpack` 并限制 V8 内存上限**（Next.js 16 默认 Turbopack 使用 Rust 原生分配器，**不吃** V8 的 `--max-old-space-size`，会在 3.5 GB 机器上直接吃满内存并把云盘 swap 拖死导致 SSH 超时；`scripts/deploy.sh` 已内置 `--webpack`、1536 MB V8 堆限制及去 `npm` 壳防孤儿 `next-server`）：
   ```bash
   SKIP_PULL=1 ./scripts/deploy.sh
   ```
3. **不要在服务器上直接跑无限制的默认 Turbopack `next build`。**

## 4. 将来首次把服务器从 `e3e2854` 切到 `hicomu1/main` 的步骤

因为服务器当前 `e3e2854` 与 `hicomu1/main` 历史分叉，**首次切换不要直接跑 `./scripts/deploy.sh`（`git pull --ff-only` 会失败）**，按以下步骤做一次性切换：

1. 确认 `free -m` 可用内存充足，并先备份当前服务器上的 `package-lock.json` 和 `scripts/deploy.sh`（或后续从 `backup-pre-hicomu1-20261213` 恢复）：
   ```bash
   cd /root/hicomu
   cp package-lock.json /tmp/hicomu-package-lock.json
   cp scripts/deploy.sh /tmp/hicomu-deploy.sh
   ```
2. 切到 `hicomu1/main`（不会动 untracked 的 `data/` 和 `.env.local`）：
   ```bash
   git fetch origin && git reset --hard origin/main
   ```
3. 把两个部署文件放回（此后它们是 untracked + `.gitignore` 状态，以后的 `git pull` 不再触碰它们）：
   ```bash
   mv /tmp/hicomu-package-lock.json package-lock.json
   mv /tmp/hicomu-deploy.sh scripts/deploy.sh
   chmod +x scripts/deploy.sh
   ```
4. 若 `package.json` 有新增依赖，先跑 `npm install`；然后带内存限制构建并启动：
   ```bash
   NODE_OPTIONS='--max-old-space-size=1536' SKIP_PULL=1 ./scripts/deploy.sh
   ```
5. 这次切换完成后，之后的常规部署就可以正常使用 `git pull --ff-only` + `deploy.sh`。
