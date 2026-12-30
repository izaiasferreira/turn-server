# turn-server

Servidor TURN/STUN genérico (coturn) para as ligações WebRTC de qualquer app —
MeuApê, CatTalk e os próximos. Um relay só, reutilizável: cada app gera a
própria credencial efêmera a partir do segredo compartilhado, sem conta fixa
por usuário e sem prender o servidor a um app.

Sem TURN, chamada entre redes diferentes (4G × Wi-Fi, NAT simétrico) toca mas
o áudio não fecha. Com TURN, a mídia passa pelo relay quando a conexão direta
não é possível.

## Subir no Dokploy

1. **DNS**: crie o registro `A` `turn.izi.tec.br` apontando para o IP público
   do servidor do Dokploy.
2. **Firewall do servidor**: libere
   - `3478/udp` e `3478/tcp` (STUN/TURN)
   - `5349/tcp` (TURN sobre TLS, opcional)
   - `49152-65535/udp` (faixa de relay da mídia)
3. **Novo app no Dokploy** a partir deste repositório, tipo **Compose**
   (`docker-compose.yml`). Ele usa `network_mode: host` de propósito: o relay
   precisa de milhares de portas UDP e mapear isso no Docker é lento/frágil.
4. **Variáveis de ambiente** no Dokploy:

   | Variável | Valor |
   |---|---|
   | `TURN_SECRET` | segredo forte, ex. saída de `openssl rand -hex 32` |
   | `TURN_REALM` | `turn.izi.tec.br` |
   | `TURN_EXTERNAL_IP` | IP público do servidor |

5. Deploy. O healthcheck confirma o coturn de pé; o log do container mostra
   as alocações de relay.

> O segredo nunca vai para o repositório. Ele vive só como variável de
> ambiente no Dokploy e no backend de cada app.

## Ligar um app (MeuApê, CatTalk, qualquer um)

No backend do app, configure:

```env
TURN_URLS=turn:turn.izi.tec.br:3478?transport=udp,turn:turn.izi.tec.br:3478?transport=tcp
TURN_SECRET=<o mesmo segredo do Dokploy>
STUN_URLS=stun:turn.izi.tec.br:3478
```

E gere a credencial efêmera por chamada/sessão (válida por 1 hora, por
exemplo). Exemplo Node pronto em
[`examples/credencial-efemera.js`](examples/credencial-efemera.js):

```js
const crypto = require('node:crypto');

function gerarCredencialTurn(segredo, app, ttlSegundos = 3600) {
  const expira = Math.floor(Date.now() / 1000) + ttlSegundos;
  const username = `${expira}:${app}`; // ex.: "1798656000:meuape"
  const credential = crypto.createHmac('sha1', segredo)
    .update(username).digest('base64');
  return { username, credential };
}
```

O navegador/cliente recebe só `username` + `credential` (nunca o segredo):

```js
const pc = new RTCPeerConnection({
  iceServers: [
    { urls: 'stun:turn.izi.tec.br:3478' },
    { urls: ['turn:turn.izi.tec.br:3478?transport=udp',
             'turn:turn.izi.tec.br:3478?transport=tcp'],
      username, credential },
  ],
});
```

### Separando os apps

- O sufixo do `username` é o nome do app (`meuape`, `cattalk`, ...): é assim
  que logs e cotas distinguem quem está usando o relay.
- Limites anti-abuso já configurados (ajustáveis por variável no compose):
  `TURN_MAX_BPS=1000000` (1 Mbps por sessão, sobra para áudio),
  `TURN_USER_QUOTA=12` (alocações por usuário) e `TURN_TOTAL_QUOTA=1200`.
- Se um app precisar de isolamento total, suba outra instância com outro
  `TURN_SECRET` e outro realm — o mesmo repositório serve.

## Segurança

- Autenticação obrigatória por credencial efêmera (`use-auth-secret`); sem
  credencial válida, sem relay.
- Relay negado para faixas privadas, loopback, link-local e multicast
  (`denied-peer-ip`), para o servidor não virar ponte para a rede interna.
- Só as portas necessárias; log enxuto no stdout.
- TLS (`turns://`, porta 5349) opcional: monte certificado em `/certs` e
  defina `TURN_CERT_FILE`/`TURN_KEY_FILE` (ver `docker-compose.yml`).

## Testar

1. **Trickle ICE** (WebRTC samples): abra
   <https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/>,
   adicione `turn:turn.izi.tec.br:3478` com um `username`/`credential`
   gerados pelo exemplo e clique em *Gather candidates*. Sucesso = aparecer
   candidato do tipo `relay`.
2. **Gerar credencial de teste**:
   `TURN_SECRET=<segredo> node examples/credencial-efemera.js meuape`
3. **Na prática**: ligue de um celular no 4G para outro no Wi-Fi pelo app; se
   o áudio fechar, o relay está trabalhando (confira a alocação no log).

## Custo de banda

O relay só carrega mídia quando a conexão direta falha. Áudio Opus usa
~30–50 kbps por sentido: uma ligação de 10 minutos via relay consome
aproximadamente 40–75 MB de tráfego do servidor. Vídeo consome muito mais —
o limite de 1 Mbps por sessão segura o custo; suba `TURN_MAX_BPS` se um dia
houver vídeo.
