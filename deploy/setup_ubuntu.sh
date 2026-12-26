#!/usr/bin/env bash
# DomDeck Ubuntu 22.04 / 24.04 One-Click Cloud Deployment Script (Public Read-Only Sandbox)
# Usage:
#   bash setup_ubuntu.sh
#   bash setup_ubuntu.sh https://ghfast.top/https://github.com/hexu-a/DomDeck.git   # 国内镜像加速
set -euo pipefail

REPO_URL="${1:-https://github.com/hexu-a/DomDeck.git}"
APP_DIR="/opt/domdeck"

echo "==> [1/5] 安装基础依赖 (git, python3, nginx, curl)..."
sudo apt-get update -y
sudo apt-get install -y git python3 nginx curl

echo "==> [2/5] 拉取 DomDeck 仓库到 ${APP_DIR}..."
if [ -d "${APP_DIR}/.git" ]; then
    sudo git -C "${APP_DIR}" fetch --depth 1 origin main
    sudo git -C "${APP_DIR}" reset --hard origin/main
else
    sudo rm -rf "${APP_DIR}"
    sudo git clone --depth 1 "${REPO_URL}" "${APP_DIR}"
fi
# root owns files, www-data only gets read+execute (prevents git dubious ownership AND blocks write access)
sudo chown -R root:www-data "${APP_DIR}"
sudo chmod -R u=rwX,g=rX,o= "${APP_DIR}"

echo "==> [3/5] 配置 systemd 后台常驻服务 (只读沙箱模式)..."
sudo cp "${APP_DIR}/deploy/domdeck.service" /etc/systemd/system/domdeck.service
sudo systemctl daemon-reload
sudo systemctl enable --now domdeck
sudo systemctl restart domdeck

echo "==> [4/5] 配置 Nginx 反向代理 (80 端口)..."
sudo cp "${APP_DIR}/deploy/nginx-domdeck.conf" /etc/nginx/sites-available/domdeck
sudo ln -sf /etc/nginx/sites-available/domdeck /etc/nginx/sites-enabled/domdeck
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx

echo "==> [5/5] 校验服务健康状态..."
curl -fsS --retry 5 --retry-delay 1 http://127.0.0.1/api/config | head -c 200
echo ""
echo ""
echo "✅ DomDeck 已成功部署！"
echo "   请确保云服务器控制台防火墙/安全组已放行 TCP 80 端口，然后在浏览器访问："
echo "   http://<你的服务器公网IP>/"
