# Servidor online Pipa RJ 3D

Este serviço mantém a lista pública de salas e retransmite posições dos jogadores via WebSocket seguro quando publicado em um host HTTPS/WSS. Não exige abrir portas no roteador dos jogadores.

## Publicar no Render
1. Crie um repositório Git e envie a pasta `online_server` para ele (os arquivos desta pasta devem ficar na raiz do repositório).
2. No Render, escolha **New > Blueprint** e conecte o repositório. O `render.yaml` cria o serviço.
3. Aguarde o deploy e abra `https://SEU-SERVICO.onrender.com/health`; deve responder `ok:true`.
4. O endereço WebSocket será `wss://SEU-SERVICO.onrender.com/ws`.
5. Copie esse endereço para `ONLINE_SERVER_URL` no `scripts/main.gd` e exporte novamente o APK.

O plano gratuito pode adormecer quando não há atividade e pode ter limites/alterações do provedor. Para partidas contínuas, use instância sempre ativa. Nunca coloque senhas ou chaves privadas no APK.

## Protocolo
`create_room`, `list_rooms`, `join_room`, `state` e `leave_room`. Salas têm capacidade validada no servidor e são removidas quando o último jogador sai. O servidor limita sala a 16 jogadores e aceita mapas `rj`/`campo`.


## V84
Use o `server.js` desta versão: ele aceita até 32 pontos por linha para melhorar a detecção de cruzamentos do Rélo online. Faça deploy do servidor junto com o APK V84.
