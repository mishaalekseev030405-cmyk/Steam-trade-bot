#!/usr/bin/env bash
# Сборка VPS для Ubuntu. Только исходники, инструкции и обезличенные протоколы.
set -euo pipefail
cd "$(dirname "$0")/.."
dest=server/Torgash-VPS-update.tar.gz
inputs=(.gitignore .nvmrc package.json package-lock.json owner.js tgcloud.jsonc
 tgcloud/{handlers,lib,tasks}/*.js scripts/*.js tests/*.js
 server/{run,journal,exchange,mobile,strategy,trade,lab,replay,ops,trade.test,mobile.test,protection.test,update.test,vps.test}.mjs
 server/{build,install,update}.sh server/VPS_RU.md
 results/{vps-tests.txt,vps-history.json})
for f in "${inputs[@]}"; do [[ -f $f && ! -L $f ]]; done
grep -qx "export const owner = ''" tgcloud/lib/owner.js
if grep -Eql '([0-9]{6,}:[[:alnum:]_-]{28,}|app[0-9]+:[[:alnum:]_-]{20,}|gh[pousr]_[[:alnum:]]{28,}|github_pat_[[:alnum:]_]{20,}|-----BEGIN [[:alnum:] ]*PRIVATE KEY|[?&]key=[[:alnum:]_-]{16,})' "${inputs[@]}";then
 echo "В составе возможный секрет. Сборка прервана." >&2;exit 1
fi
printf '%s\0' "${inputs[@]}" | LC_ALL=C sort -z | tar --create --format=ustar --mtime='@0' --owner=0 --group=0 --numeric-owner --mode=0644 --null -T - | gzip -n -9 > "$dest"
gzip -t "$dest"
sha256sum "$dest" > server/VPS_SHA256SUMS.txt
cat server/VPS_SHA256SUMS.txt
