#!/usr/bin/env bash
# Обновление установленного torgash.service. Запускать через bash.
set +x
set -Eeuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset NODE_OPTIONS NODE_PATH
[[ $EUID -eq 0 ]] || { echo 'Нужны права root.' >&2; exit 1; }
root=/opt/torgash
data=/var/lib/torgash
etc=/etc/torgash
unit=torgash.service
drop=/etc/systemd/system/torgash.service.d/70-market.conf
app=$root/app
node=$root/node24/bin/node
db=$data/bot.sqlite
src=$(cd "$(dirname "$0")/.." && pwd -P)
cmd=${1:-upgrade}
case "$cmd" in upgrade|rollback|key|steam-key) ;; *) echo 'Допустимы upgrade, key, steam-key или rollback.';exit 1;; esac
exec 8>"$root/.upgrade.lock"
flock -n 8 || { echo 'Уже идёт обновление.';exit 1; }
[[ -x $node && $("$node" -v) == v24.* && -f $db && ! -L $db && -f $app/server/run.mjs && ! -L $app ]]
[[ -f $etc/bot.env ]] && grep -qx "DB_FILE=$db" "$etc/bot.env" || { echo 'Требуется стандартная установка с bot.sqlite.';exit 1; }
[[ $(systemctl show "$unit" -p User --value) == torgash && $(systemctl show "$unit" -p WorkingDirectory --value) == "$app" ]]
systemctl is-active --quiet "$unit" || { echo 'Исходная служба должна работать.';exit 1; }
install -d -m 700 "$root/backups"
install -d -m 755 "$(dirname "$drop")"
stamp=$(date -u +%Y%m%dT%H%M%SZ)-$$
snap=$root/backups/$stamp
tools=$root/.tools-$stamp
next=$root/.next-$stamp
work=$(mktemp -d "$data/.upgrade-XXXXXXXX")
chown torgash "$work"
install -d -m 700 "$snap"
stopped=0
complete=0
keyChanged=0
steamChanged=0
previous=''
if [[ $cmd == rollback ]]; then
 previous=$(cat "$root/previous")
 [[ $previous =~ ^[0-9]{8}T[0-9]{6}Z-[0-9]+$ && -f $root/backups/$previous/app/server/run.mjs ]]
fi
copy_release(){
 local from=$1 dest=$2
 install -d -m 755 "$dest"/{server,tgcloud/lib}
 install -m 644 "$from"/server/{run,exchange,journal,strategy,trade,mobile,ops}.mjs "$dest/server/"
 install -m 700 "$from/server/update.sh" "$dest/server/"
 install -m 644 "$from"/tgcloud/lib/*.js "$dest/tgcloud/lib/"
 install -m 644 "$from/package.json" "$dest/"
}
ops(){ runuser -u torgash -- "$node" "$tools/server/ops.mjs" "$@"; }
finish(){
 local rc=$?
 set +e
 unset secret
 if ((stopped && !complete)); then
  echo 'Ошибка проверки. Возвращаю предыдущее приложение, сохраняя актуальный журнал.' >&2
  systemctl stop "$unit"
  if [[ -d $snap/app ]]; then
   if [[ -d $app ]]; then mv "$app" "$snap/failed-app"; fi
   mv "$snap/app" "$app"
  fi
  if [[ -f $snap/drop ]]; then install -m 644 "$snap/drop" "$drop"; else rm -f "$drop"; fi
  if ((keyChanged)); then
   if [[ -f $snap/old-key ]]; then install -m 600 "$snap/old-key" "$etc/market.key"; else rm -f "$etc/market.key"; fi
  fi
  if ((steamChanged)); then
   if [[ -f $snap/old-steam ]]; then install -m 600 "$snap/old-steam" "$etc/steam.key"; else rm -f "$etc/steam.key"; fi
  fi
  systemctl daemon-reload
  systemctl start "$unit" 8>&- && systemctl is-active --quiet "$unit" || echo 'Проверьте службу вручную. Журнал не заменён.' >&2
  rc=1
 fi

 rm -f "$snap/old-key" "$etc/.market-$stamp" "$snap/old-steam" "$etc/.steam-$stamp"
 rm -rf -- "$tools" "$next" "$work"
 exit "$rc"
}
trap finish EXIT
trap 'exit 1' INT TERM HUP
if [[ $cmd == upgrade ]]; then
 (cd "$src"; "$node" --import ./tests/offline.js --test server/vps.test.mjs server/trade.test.mjs server/mobile.test.mjs server/protection.test.mjs >"$snap/tests.txt") || { echo "Локальные тесты выпуска не прошли. Служба не остановлена. Протокол в $snap/tests.txt";exit 1; }
fi
copy_release "$src" "$tools"
if [[ $cmd == rollback ]]; then
 cp -a "$root/backups/$previous/app" "$next"
else
 copy_release "$src" "$next"
fi
(cd "$next"; "$node" --input-type=module -e 'await import("./server/run.mjs")')
read_key(){
 local name=$1 label=$2 secret
 printf '%s. Скрытый ввод. При обновлении Enter пропускает ввод > ' "$label" > /dev/tty
 IFS= read -rs secret < /dev/tty
 printf '\n' >/dev/tty
 if [[ -n $secret || $cmd != upgrade ]]; then
  if [[ $name == steam ]]; then
   [[ $secret =~ ^[A-Fa-f0-9]{32}$ ]] || { echo 'Неверный формат ключа Steam.';exit 1; }
  else
   [[ $secret =~ ^[A-Za-z0-9_.-]{16,160}$ ]] || { echo 'Неверный формат ключа Market.CSGO.';exit 1; }
  fi
  printf '%s' "$secret" > "$etc/.$name-$stamp"
 fi
 unset secret
}
if [[ $cmd == key || ( $cmd == upgrade && ${2:-} == --prompt && ! -s $etc/market.key ) ]]; then
 read_key market 'Ключ Market.CSGO'
fi
if [[ $cmd == steam-key || ( $cmd == upgrade && ${2:-} == --prompt && ! -s $etc/steam.key && ( -s $etc/.market-$stamp || -s $etc/market.key ) ) ]]; then
 read_key steam 'Личный ключ Steam Web API для чтения истории обменов. Только для режима Steam. Для Альфаскинов пропустите'
fi
marketFile=$etc/market.key
steamFile=$etc/steam.key
if [[ -f $etc/.market-$stamp ]];then marketFile=$etc/.market-$stamp;fi
if [[ -f $etc/.steam-$stamp ]];then steamFile=$etc/.steam-$stamp;fi
if [[ -s $steamFile && -s $marketFile ]] && cmp -s "$steamFile" "$marketFile";then
 echo 'Ключи сервисов должны различаться.';exit 1
fi
if [[ -f $etc/steam.key ]]; then install -m 600 "$etc/steam.key" "$snap/old-steam"; fi
if [[ -f $drop ]]; then cp -a "$drop" "$snap/drop"; fi
if [[ -f $etc/market.key ]]; then install -m 600 "$etc/market.key" "$snap/old-key"; fi
echo 'Останавливаю службу для согласованной копии...'
systemctl stop "$unit"
stopped=1
if systemctl is-active --quiet "$unit"; then exit 1; fi
cd "$root"
ops backup "$db" "$work/safe.sqlite"
install -m 600 "$work/safe.sqlite" "$snap/bot.sqlite"
# Резервную базу не подменяем даже при откате. Сначала мигрируем отдельную копию.
ops backup "$work/safe.sqlite" "$work/trial.sqlite"
ops migrate "$work/trial.sqlite" "$work/safe.sqlite"
mv "$app" "$snap/app"
ops migrate "$db" "$work/safe.sqlite"
mv "$next" "$app"
if [[ $cmd == rollback ]]; then
 if [[ -f $root/backups/$previous/drop ]]; then install -m 644 "$root/backups/$previous/drop" "$drop"; else rm -f "$drop"; fi
else
 if [[ -f $etc/.market-$stamp ]]; then
  keyChanged=1
  mv "$etc/.market-$stamp" "$etc/market.key"
 elif [[ ! -f $etc/market.key ]]; then
  keyChanged=1
  install -m 600 /dev/null "$etc/market.key"
 fi
 chmod 600 "$etc/market.key"
 if [[ -f $etc/.steam-$stamp ]]; then
  steamChanged=1
  mv "$etc/.steam-$stamp" "$etc/steam.key"
 fi
 printf '[Service]\nLimitCORE=0\n' > "$drop"
 if [[ -s $etc/market.key ]]; then printf 'LoadCredential=market:%s/market.key\n' "$etc" >> "$drop"; fi
 if [[ -s $etc/steam.key ]]; then
  chmod 600 "$etc/steam.key"
  printf 'LoadCredential=steam:%s/steam.key\n' "$etc" >> "$drop"
 fi
 chmod 644 "$drop"
fi
systemctl daemon-reload
systemctl start "$unit" 8>&-
expect=0
expectSteam=0
if [[ -s $etc/steam.key ]]; then expectSteam=1; fi
if [[ -s $etc/market.key ]]; then expect=1; fi
ready=0
for ((i=0;i<35;i++)); do
 sleep 1
 systemctl is-active --quiet "$unit" || continue
 pid=$(systemctl show "$unit" -p MainPID --value)
 [[ $pid =~ ^[1-9][0-9]*$ ]] || continue
 if [[ -f $app/server/ops.mjs ]]; then
  ops ready "$db" "$pid" "$expect" "$expectSteam" 2>/dev/null || continue
 else
  ((i>=3)) || continue
 fi
 sleep 2
 systemctl is-active --quiet "$unit" && [[ $(systemctl show "$unit" -p MainPID --value) == "$pid" ]] || continue
 ops verify "$db" "$work/safe.sqlite"
 ready=1
 break
done
((ready)) || exit 1
if [[ $cmd != key && $cmd != steam-key ]]; then
 printf '%s\n' "$stamp" > "$root/previous.tmp"
 mv "$root/previous.tmp" "$root/previous"
fi
complete=1
echo "Служба работает. Копия приложения и SQLite в $snap"
if [[ $cmd == rollback ]]; then
 echo 'Откат выполнен. Актуальная SQLite и записи о сделках сохранены.'
else
 echo 'Покупки и продажи выключены. /start → Автоторговля → Лимиты.'
 if (( !expect )); then echo 'Ввод ключа отдельной командой: sudo bash /opt/torgash/app/server/update.sh key';fi
 if (( !expectSteam )); then echo 'Только для Steam потребуется история обменов. Ввод ключа Steam Web API на VPS командой sudo bash /opt/torgash/app/server/update.sh steam-key';fi
 echo 'Возврат к предыдущему выпуску: sudo bash /opt/torgash/app/server/update.sh rollback'
fi
