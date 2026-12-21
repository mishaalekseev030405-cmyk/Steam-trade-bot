#!/usr/bin/env bash
# Загрузчик фиксированной сборки Торгаша. Флаг --check не останавливает службу.
set +x
(
set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset NODE_OPTIONS NODE_PATH
case "${1:-upgrade}" in
  --check) ;;
  upgrade) [[ $EUID -eq 0 && -c /dev/tty ]] || { echo 'Выполните через sudo в терминале VPS.' >&2; exit 1; } ;;
  *) echo 'Допустим флаг --check.' >&2; exit 1 ;;
esac
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
curl --proto '=https' --tlsv1.2 -fsSL --retry 2 --connect-timeout 15 --max-time 120 'https://raw.githubusercontent.com/mishaalekseev030405-cmyk/Steam-trade-bot/6260d52d49e5ba7653e7c96c7286efc201467988/cs2-trade-one-js/telegram/server/Torgash-VPS-update.tar.gz' -o release.tar.gz
printf '%s  release.tar.gz\n' '624720a65de2cc88057683ea59eddfbf4463aff3b069a1559e242c2f2fe47a18' | sha256sum --check
tar --no-same-owner -xzf release.tar.gz
if [[ ${1:-} == --check ]]; then
  /opt/torgash/node24/bin/node --import ./tests/offline.js --test server/vps.test.mjs server/trade.test.mjs server/mobile.test.mjs
  exit 0
fi
bash server/update.sh upgrade --prompt
)
