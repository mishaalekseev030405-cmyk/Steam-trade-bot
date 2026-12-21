#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
if [[ $EUID -ne 0 ]]; then echo "Запустите установку от root."; exit 1; fi
if [[ $(uname -m) != x86_64 ]]; then echo "Этот установщик для Linux x86_64."; exit 1; fi
if systemctl is-active --quiet torgash.service; then
  echo "Торгаш уже работает. Проверка: systemctl status torgash --no-pager"
  exit 0
fi
root=/opt/torgash
runtime=$root/node24
node=$runtime/bin/node
if [[ ! -x "$node" ]] || [[ $("$node" -v) != v24.24.0 ]]; then
  echo "Установка Node.js 24.24.0 из официального выпуска..."
  temp=$(mktemp -d)
  trap 'rm -rf -- "$temp"' EXIT
  name=node-v24.24.0-linux-x64.tar.xz
  curl --proto '=https' --tlsv1.2 -fsSL --retry 2 --connect-timeout 20 --max-time 240 "https://nodejs.org/dist/v24.24.0/$name" -o "$temp/$name"
  (cd "$temp"; printf '%s  %s\n' e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 "$name" | sha256sum --check)
  install -d -m 755 "$runtime"
  tar --extract --xz --file="$temp/$name" --strip-components=1 --directory="$runtime" --no-same-owner
  chmod 755 "$runtime"
fi
"$node" --version
"$node" --import ./tests/offline.js --test server/vps.test.mjs
install -d -m 755 "$root" "$root/app"
install -d -m 700 /etc/torgash
if ! id torgash >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/torgash --shell /usr/sbin/nologin torgash
fi
install -d -m 700 -o torgash -g "$(id -gn torgash)" /var/lib/torgash
install -d -m 755 "$root/app/tgcloud" "$root/app/server"
cp -r tgcloud/lib "$root/app/tgcloud/"
chmod -R a+rX "$root/app/tgcloud"
install -m 644 package.json "$root/app/package.json"
install -m 644 server/{run,journal,exchange,mobile,strategy,trade,ops}.mjs "$root/app/server/"
install -m 700 server/update.sh "$root/app/server/"
if [[ ! -f /etc/torgash/bot.env ]]; then
  echo "Открой @BotFather → Torgash → API Token. Вставь обычный токен бота."
  echo "В терминале токен не отображается. Не отправляй его в чат и не фотографируй."
  read -rsp 'Токен: ' token
  echo
  if [[ ! "$token" =~ ^[0-9]{5,16}:[A-Za-z0-9_-]{20,100}$ ]]; then echo "Неверный формат токена. Запусти установку повторно."; exit 1; fi
  BOT_TOKEN="$token" "$node" --input-type=module -e '
    import {botAPI} from "./server/run.mjs";
    try {
      const api=botAPI(process.env.BOT_TOKEN);
      const bot=await api("getMe");
      if ((await api("getWebhookInfo")).url) { console.error("У бота уже настроен webhook. Сначала остановите старую установку."); process.exit(1); }
      console.log("Проверен бот @"+bot.username);
    } catch { console.error("Telegram не принял токен или нет соединения. Повторите установку."); process.exit(1); }'
  code=$("$node" -e 'console.log(require("node:crypto").randomBytes(16).toString("hex"))')
  printf 'BOT_TOKEN=%s\nSETUP_CODE=%s\nDB_FILE=/var/lib/torgash/bot.sqlite\n' "$token" "$code" > /etc/torgash/bot.env
  unset token
fi
chmod 600 /etc/torgash/bot.env
cat > /etc/systemd/system/torgash.service <<'UNIT'
[Unit]
Description=Torgash CS2 personal market scanner
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=torgash
EnvironmentFile=/etc/torgash/bot.env
WorkingDirectory=/opt/torgash/app
ExecStart=/opt/torgash/node24/bin/node /opt/torgash/app/server/run.mjs
Restart=on-failure
RestartSec=10
TimeoutStopSec=45
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=/var/lib/torgash

[Install]
WantedBy=multi-user.target
UNIT
chmod 644 /etc/systemd/system/torgash.service
systemctl daemon-reload
systemctl enable --now torgash.service
sleep 3
if ! systemctl is-active --quiet torgash.service; then
  echo "Запуск не подтверждён. Выполните journalctl -u torgash -n 25 --no-pager"
  exit 1
fi
echo "Служба запущена. Выполни один раз в личном чате с ботом команду ниже."
echo "Это секретный код привязки. Не отправляй скриншот кода другим людям."
printf '/start %s\n' "$(sed -n 's/^SETUP_CODE=//p' /etc/torgash/bot.env)"
echo "Позже отправляй обычный /start. Телефон и терминал можно закрыть."
echo "Проверка службы: systemctl status torgash --no-pager"
