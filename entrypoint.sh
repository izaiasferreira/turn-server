#!/bin/sh
# Gera a configuração do coturn a partir do ambiente e sobe o servidor.
# O segredo (TURN_SECRET) nunca é escrito em arquivo do repositório;
# ele só existe como variável de ambiente no servidor (Dokploy) e num arquivo
# temporário do container, legível só pelo coturn.
set -eu

: "${TURN_SECRET:?Defina TURN_SECRET (segredo compartilhado com os apps)}"

REALM="${TURN_REALM:-turn.izi.tec.br}"
LISTENING_PORT="${TURN_LISTENING_PORT:-3478}"
TLS_PORT="${TURN_TLS_PORT:-5349}"
MIN_PORT="${TURN_MIN_PORT:-49152}"
MAX_PORT="${TURN_MAX_PORT:-65535}"
MAX_BPS="${TURN_MAX_BPS:-1000000}"
USER_QUOTA="${TURN_USER_QUOTA:-30}"
TOTAL_QUOTA="${TURN_TOTAL_QUOTA:-6000}"

# O segredo vai por arquivo: na linha de comando, qualquer usuário do servidor
# o leria com um `ps`.
umask 077
CONF="$(mktemp)"
printf 'static-auth-secret=%s\n' "${TURN_SECRET}" > "${CONF}"

ARGS="-c ${CONF} --use-auth-secret"
ARGS="${ARGS} --realm=${REALM} --server-name=${REALM}"
ARGS="${ARGS} --listening-port=${LISTENING_PORT}"
ARGS="${ARGS} --min-port=${MIN_PORT} --max-port=${MAX_PORT}"
ARGS="${ARGS} --fingerprint --lt-cred-mech --no-cli --no-rfc5780"
# Na rede do servidor, escutar só no IP público, e não em cada rede do Docker.
if [ -n "${TURN_LISTENING_IP:-}" ]; then
  ARGS="${ARGS} --listening-ip=${TURN_LISTENING_IP} --relay-ip=${TURN_LISTENING_IP}"
fi
# Limites para um app/usuário não abusar do relay. max-bps é em BYTES por
# segundo, por alocação e por sentido.
ARGS="${ARGS} --max-bps=${MAX_BPS} --user-quota=${USER_QUOTA} --total-quota=${TOTAL_QUOTA}"
# Nunca retransmitir para rede interna/loopback (anti SSRF/abuso).
ARGS="${ARGS} --denied-peer-ip=0.0.0.0-0.255.255.255"
ARGS="${ARGS} --denied-peer-ip=10.0.0.0-10.255.255.255"
ARGS="${ARGS} --denied-peer-ip=100.64.0.0-100.127.255.255"
ARGS="${ARGS} --denied-peer-ip=127.0.0.0-127.255.255.255"
ARGS="${ARGS} --denied-peer-ip=169.254.0.0-169.254.255.255"
ARGS="${ARGS} --denied-peer-ip=172.16.0.0-172.31.255.255"
ARGS="${ARGS} --denied-peer-ip=192.0.0.0-192.0.0.255"
ARGS="${ARGS} --denied-peer-ip=192.0.2.0-192.0.2.255"
ARGS="${ARGS} --denied-peer-ip=192.168.0.0-192.168.255.255"
ARGS="${ARGS} --denied-peer-ip=198.51.100.0-198.51.100.255"
ARGS="${ARGS} --denied-peer-ip=203.0.113.0-203.0.113.255"
ARGS="${ARGS} --denied-peer-ip=224.0.0.0-255.255.255.255"
# Loopback já é negado por padrão no coturn (só --allow-loopback-peers libera).
# Mídia WebRTC é UDP: sem relay TCP, ninguém usa o servidor para abrir conexão
# com outros serviços.
ARGS="${ARGS} --no-multicast-peers --no-tcp-relay"
# Log enxuto no stdout do container.
ARGS="${ARGS} --simple-log --log-file=stdout"

# IP público do servidor. Sem isso, atrás de NAT o relay anuncia
# endereço interno e a mídia não fecha. Formato: IP ou IP_PUBLICO/IP_INTERNO.
if [ -n "${TURN_EXTERNAL_IP:-}" ]; then
  ARGS="${ARGS} --external-ip=${TURN_EXTERNAL_IP}"
fi

# TLS (turns://) só se houver certificado montado.
if [ -n "${TURN_CERT_FILE:-}" ] && [ -n "${TURN_KEY_FILE:-}" ]; then
  ARGS="${ARGS} --tls-listening-port=${TLS_PORT} --cert=${TURN_CERT_FILE} --pkey=${TURN_KEY_FILE}"
else
  ARGS="${ARGS} --no-tls --no-dtls"
fi

# shellcheck disable=SC2086
exec turnserver ${ARGS} "$@"
