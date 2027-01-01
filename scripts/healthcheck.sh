#!/bin/sh
# Saudável se o coturn responder a um pedido STUN na porta de escuta.
set -eu
PORT="${TURN_LISTENING_PORT:-3478}"
# turnutils_stunclient vem na imagem do coturn; se não existir, cai para /proc.
if command -v turnutils_stunclient >/dev/null 2>&1; then
  turnutils_stunclient -p "${PORT}" "${TURN_LISTENING_IP:-127.0.0.1}" >/dev/null 2>&1
else
  grep -q turnserver /proc/*/cmdline 2>/dev/null
fi
