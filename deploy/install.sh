set -euo pipefail
if [[ ${EUID} -ne 0 ]]; then echo 'Запустите: sudo bash deploy/install.sh ВЕРСИЯ' >&2; exit 1; fi
SRC=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
VERSION=${1:-submission-1}
[[ -x /usr/local/bin/node ]] || { echo 'Node не найден в /usr/local/bin/node' >&2; exit 1; }
command -v nginx >/dev/null && command -v curl >/dev/null
cd "$SRC"

npm ci --omit=dev
node --test

id filelab >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/filelab --shell /usr/sbin/nologin filelab
systemctl stop filelab-api filelab-worker 2>/dev/null || true

rm -rf /opt/filelab
install -d -m 755 -o root -g root /opt/filelab /opt/filelab/src /var/www/filelab
install -d -m 750 -o filelab -g filelab /var/lib/filelab
install -m 644 server.mjs worker.mjs package.json package-lock.json /opt/filelab/
install -m 644 src/*.mjs /opt/filelab/src/
cp -r node_modules /opt/filelab/node_modules
chown -R root:root /opt/filelab /var/www/filelab
chmod -R u+rwX,go+rX,go-w /opt/filelab
install -m 644 -o root -g root public/index.html public/app.js /var/www/filelab/
printf '%s\n' "$VERSION" > /opt/filelab/VERSION

[[ -f /etc/filelab.env ]] || install -m 600 -o root -g root deploy/filelab.env /etc/filelab.env
install -m 644 deploy/filelab-api.service deploy/filelab-worker.service /etc/systemd/system/
install -m 644 deploy/filelab.nginx /etc/nginx/sites-available/filelab
[[ -L /etc/nginx/sites-enabled/default ]] && unlink /etc/nginx/sites-enabled/default
ln -sfn /etc/nginx/sites-available/filelab /etc/nginx/sites-enabled/filelab
nginx -t

systemctl daemon-reload
systemctl enable --now filelab-api filelab-worker nginx
systemctl restart filelab-api filelab-worker
systemctl reload nginx

for _ in {1..30}; do
  if curl --max-time 1 -fsS http://127.0.0.1/api/health | grep -q '"topic":"44"'; then
    echo "Готово: версия $VERSION"; exit 0
  fi
  sleep 1
done
echo 'Службы установлены, но /api/health не отвечает. Смотрите journalctl -u filelab-api' >&2
exit 1
