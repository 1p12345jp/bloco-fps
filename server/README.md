# Servidor multiplayer do BLOCO FPS

Este serviço mantém salas e retransmite eventos entre jogadores conectados. Ele ainda é a infraestrutura inicial: o cliente do jogo precisa ser integrado ao protocolo para sincronizar movimento, tiros e estado da partida.

## Rodar localmente

Requer Node.js 20 ou superior.

```bash
cd server
npm install
npm start
```

Teste de saúde: `http://localhost:3000/health`

## Publicar em um host Node.js

Configure um serviço Web Service apontando para este repositório:
- Root Directory: `server`
- Build Command: `npm install`
- Start Command: `npm start`

O host precisa aceitar conexões WebSocket e fornecer HTTPS/WSS. A porta é lida de `PORT`.

Depois de publicar, teste a URL terminada em `/health`. No jogo, a URL de conexão deverá usar `wss://` (não `ws://`) quando o site estiver em HTTPS.

## Mensagens WebSocket

Cliente -> servidor:
- `{"type":"set_name","name":"Jogador"}`
- `{"type":"create_room"}`
- `{"type":"join_room","code":"ABC234"}`
- `{"type":"find_public"}`
- `{"type":"leave_room"}`
- `{"type":"game_event","event":"...","data":{}}`

Servidor -> cliente:
- `connected`, `name_set`, `room_created`, `joined_room`
- `player_joined`, `player_left`, `host_changed`, `left_room`
- `game_event`, `error`

Limite inicial: 8 jogadores por sala. Não envie dados pessoais. Eventos do cliente são dados não confiáveis; pontuação, dano e resultados precisam ser validados pelo servidor antes de uma versão pública competitiva.
