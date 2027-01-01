# turn-server

Servidor TURN/STUN genérico (coturn) para as ligações WebRTC de qualquer app —
MeuApê, CatTalk e os próximos. Um relay só, reutilizável: cada app gera a
própria credencial efêmera a partir do segredo compartilhado, sem conta fixa
por usuário e sem prender o servidor a um app.

Sem TURN, chamada entre redes diferentes (4G × Wi-Fi, NAT simétrico) toca mas
o áudio não fecha. Com TURN, a mídia passa pelo relay quando a conexão direta
não é possível.

> **Vai passar o trabalho a um agente de IA?** Mande a ele só este endereço:
> <https://raw.githubusercontent.com/izaiasferreira/turn-server/main/AGENTES.md>
> Serve para ligar um app ao TURN que já existe e para subir um servidor novo.

## Subir no Dokploy

1. **DNS**: crie o registro `A` `turn.izi.tec.br` apontando para o IP público
   do servidor do Dokploy.
2. **Firewall do servidor**: libere
   - `3478/udp` e `3478/tcp` (STUN/TURN)
   - `5349/tcp` (TURN sobre TLS, opcional)
   - `49152-65535/udp` (faixa de relay da mídia)
3. **Serviço no Dokploy** a partir deste repositório. O coturn precisa estar na
   **rede do servidor** (host): o relay usa milhares de portas UDP e mapear
   isso no Docker é lento/frágil. Há dois jeitos:
   - **Application** (Dockerfile), como está hoje em `turn.izi.tec.br`. Em
     *Advanced → Swarm Settings*: *Network* `[{"Target":"host"}]`, *Update
     Config* `{"Parallelism":1,"Order":"stop-first"}` (a versão nova só sobe
     depois que a antiga solta a porta) e a rede `dokploy-network` desligada.
     Sem isso o serviço sobe, mas ninguém de fora o alcança.
   - **Compose** (`docker-compose.yml`), que já traz `network_mode: host`.
4. **Variáveis de ambiente** no Dokploy:

   | Variável | Valor |
   |---|---|
   | `TURN_SECRET` | segredo forte, ex. saída de `openssl rand -hex 32` |
   | `TURN_REALM` | `turn.izi.tec.br` |
   | `TURN_EXTERNAL_IP` | IP público do servidor |
   | `TURN_LISTENING_IP` | IP da placa de rede onde escutar: o próprio IP público quando ele está direto no servidor, ou o IP interno atrás de NAT. Vazio = todas as redes, inclusive as do Docker |

5. Deploy. O healthcheck confirma o coturn de pé; o log do container mostra
   as alocações de relay.

> O segredo nunca vai para o repositório. Ele vive só como variável de
> ambiente no Dokploy e no backend de cada app.

## Ligar um app (MeuApê, CatTalk, qualquer um)

No backend do app, configure:

```env
TURN_URLS=turn:turn.izi.tec.br:3478?transport=udp,turn:turn.izi.tec.br:3478?transport=tcp,turns:turn.izi.tec.br:443?transport=tcp
TURN_SECRET=<o mesmo segredo do Dokploy>
STUN_URLS=stun:turn.izi.tec.br:3478
```

E gere a credencial efêmera por chamada/sessão (válida por 1 hora, por
exemplo). Exemplo Node pronto em
[`examples/credencial-efemera.js`](examples/credencial-efemera.js):

```js
const crypto = require('node:crypto');

function gerarCredencialTurn(segredo, quem, ttlSegundos = 3600) {
  const expira = Math.floor(Date.now() / 1000) + ttlSegundos;
  const username = `${expira}:${quem}`; // ex.: "1798656000:meuape-42"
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
             'turn:turn.izi.tec.br:3478?transport=tcp',
             'turns:turn.izi.tec.br:443?transport=tcp'],
      username, credential },
  ],
});
```

### Separando os apps

- O sufixo do `username` identifica o app **e a pessoa** (`meuape-42`,
  `cattalk-7`, ...). O coturn conta a cota por tudo que vem depois do `:`: se o
  sufixo for só o nome do app, todos os usuários dele dividem a mesma cota e as
  ligações passam a falhar quando várias acontecem juntas. Use um id interno,
  nunca nome, telefone ou e-mail, porque ele aparece no log.
- Limites anti-abuso já configurados (ajustáveis por variável de ambiente):
  - `TURN_MAX_BPS=1000000`: **bytes** por segundo, por alocação e por sentido.
    São 8 Mbps, o bastante para vídeo.
  - `TURN_USER_QUOTA=30`: alocações por usuário. Uma chamada pode gastar várias
    (UDP e TCP, para cada placa de rede do aparelho), e as de uma conexão que
    caiu levam até 10 minutos para vencer.
  - `TURN_TOTAL_QUOTA=6000`: alocações no servidor inteiro. Só cabe na faixa de
    16 mil portas acima; ao reduzir a faixa, reduza também esta cota.
- Se um app precisar de isolamento total, suba outra instância com outro
  `TURN_SECRET` e outro realm — o mesmo repositório serve.

## Segurança

- Autenticação obrigatória por credencial efêmera (`use-auth-secret`); sem
  credencial válida, sem relay.
- Relay negado para faixas privadas, loopback, link-local e multicast
  (`denied-peer-ip`), para o servidor não virar ponte para a rede interna.
- Relay só de UDP (`no-tcp-relay`): a mídia é UDP, e sem relay TCP ninguém usa
  o servidor para abrir conexão com outros serviços. O cliente continua podendo
  **falar com o TURN** por TCP (`?transport=tcp`).
- O segredo não aparece na linha de comando do processo.
- Só as portas necessárias; log enxuto no stdout.
- TLS (`turns://`, porta 5349) opcional: monte certificado em `/certs` e
  defina `TURN_CERT_FILE`/`TURN_KEY_FILE` (ver `docker-compose.yml`).

## Testar

Sem navegador, com o segredo no ambiente: `node examples/testar.cjs`. Ele abre o
relay pelos três endereços, manda mensagens por ele e confere que um segredo
errado é recusado. Os outros jeitos:

1. **Trickle ICE** (WebRTC samples): abra
   <https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/>,
   adicione `turn:turn.izi.tec.br:3478` com um `username`/`credential`
   gerados pelo exemplo e clique em *Gather candidates*. Sucesso = aparecer
   candidato do tipo `relay`.
2. **Gerar credencial de teste**:
   `TURN_SECRET=<segredo> node examples/credencial-efemera.js meuape-teste`
3. **Na prática**: ligue de um celular no 4G para outro no Wi-Fi pelo app; se
   o áudio fechar, o relay está trabalhando (confira a alocação no log).

## Custo de banda

O relay só carrega mídia quando a conexão direta falha. Áudio Opus usa
~30–50 kbps por sentido: uma ligação de 10 minutos via relay consome
aproximadamente 40–75 MB de tráfego do servidor. Vídeo consome muito mais:
cada alocação pode chegar a 8 Mbps por sentido. Para segurar o custo num
servidor só de áudio, baixe `TURN_MAX_BPS` (125000 = 1 Mbps).
