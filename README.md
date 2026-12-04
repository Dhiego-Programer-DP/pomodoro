# Pomodoro

Pomodoro para Windows, leve (Tauri) e 100% offline. Criado por Dhiego.

## Fase 1
- Timer de foco, pausa curta e pausa longa, com tempos configuráveis
- Máquina de estados baseada no horário de término (não atrasa minimizado)
- Tarefas com estimativa de pomodoros
- Alarmes separados para o fim do foco e o fim da pausa, sons próprios importáveis e tique-taque opcional
- Notificações do Windows
- Estatísticas do dia
- Atalhos: Espaço (iniciar/pausar), R (reiniciar), S (pular)

## Fase 2 (atual)
- Biblioteca: adicione pastas; o app lê subpastas, título, artista, álbum, duração e capa
- Leitura incremental: só relê arquivos novos ou alterados (abre rápido com milhares de músicas)
- Fila visível e editável: arrastar para reordenar, tocar a seguir, adicionar ao fim, remover
- Aleatório que embaralha a fila inteira (Fisher-Yates) e restaura a ordem ao desligar
- Repetir: desligado / fila inteira / uma música
- Barra de tempo, volume com curva natural, mudo, teclas de mídia do teclado
- A fila e a posição da música são salvas: ao reabrir, continua de onde parou

## Próximas fases
3. Integração música ↔ timer · 4. Janela mini · 5. Relatórios · 6. Ajustes finais

## Como compilar
O GitHub Actions compila sozinho a cada push na branch `main`
(aba **Actions** → execução mais recente → **Artifacts**):
- **Pomodoro-instalador**: instalador com o WebView2 embutido (funciona offline até na instalação)
- **Pomodoro-portatil**: só o `.exe`, sem instalar (precisa do WebView2, que já vem no Windows 10/11)

## Estrutura
```
src/                 interface (HTML/CSS/JS, sem dependências externas)
  js/engine.js       motor do timer (lógica pura)
  js/db.js           acesso ao banco e configurações
  js/sounds.js       alarmes e tique-taque
  js/tasks.js        tarefas
  js/queue.js        lógica da fila (pura)
  js/player.js       liga a fila ao áudio
  js/vlist.js        lista virtualizada com arrastar
  js/music.js        tela de música e barra do player
  js/main.js         liga tudo à tela
src-tauri/           núcleo nativo (Rust)
  src/lib.rs         comandos: banco, agendador de fim de ciclo, sons
  src/db.rs          SQLite + migrações (esquema completo já criado)
  src/music.rs       varredura de pastas, metadados, capas, fila
```

Os dados ficam em `%APPDATA%\com.dhiego.pomodoro\pomodoro.db`.
