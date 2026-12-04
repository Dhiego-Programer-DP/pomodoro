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

## Fase 2
- Biblioteca: adicione pastas; o app lê subpastas, título, artista, álbum, duração e capa
- Leitura incremental: só relê arquivos novos ou alterados (abre rápido com milhares de músicas)
- Fila visível e editável: arrastar para reordenar, tocar a seguir, adicionar ao fim, remover
- Aleatório que embaralha a fila inteira (Fisher-Yates) e restaura a ordem ao desligar
- Repetir: desligado / fila inteira / uma música
- Barra de tempo, volume com curva natural, mudo, teclas de mídia do teclado
- A fila e a posição da música são salvas: ao reabrir, continua de onde parou

## Fase 3 — música ligada ao timer
- Fim do foco: a música baixa o volume aos poucos (2 s) e pausa, guardando o segundo exato
- Início do próximo foco: volta dali, subindo o volume aos poucos
- "Na pausa": silêncio, tocar a fila da pausa ou continuar a mesma música
- Duas filas independentes (foco e pausa), cada uma lembrando a música e a posição
- Só uma toca por vez; o alarme não briga com a música
- Ação manual vence a automação: se você pausar ou der play, o timer respeita

## Fase 4 — janela mini
- Botão "Mini" no topo ou Ctrl+M: janela pequena, sem bordas, sempre por cima de tudo
- Timer, barra de progresso, música atual, iniciar/pausar, pular, tocar/pausar música e próxima
- Arrasta por qualquer parte livre, redimensiona pelas bordas, lembra posição e tamanho
- Se o monitor onde ela estava sumir, volta para o canto inferior direito
- Opacidade do fundo ajustável; texto continua nítido
- A mini não tem timer próprio: mostra o estado da principal, então as duas nunca discordam

## Fase 5 (atual) — relatórios
- Períodos: hoje, semana, mês, 30 dias, ano ou personalizado
- Tempo focado, pomodoros, taxa de conclusão, média por dia ativo, sequência de dias
- Gráfico por dia (ou por mês no ano), por tarefa e mapa de calor dia × hora
- Exporta PDF (gerado pelo WebView2, A4) e Excel (abas Resumo, Por dia, Por tarefa, Sessões)
- Os arquivos ficam no computador; nada vai para a nuvem
- O nome da tarefa fica gravado na sessão (apagar a tarefa não some com o histórico)

Também: aparência clara, escura ou seguindo o Windows; janela mini abre na hora e fecha junto com o app.

## Próximas fases
6. Conta e sincronização entre dispositivos (Firebase) · Integração música ↔ timer · 4. Janela mini · 5. Relatórios · 6. Ajustes finais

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
  js/player.js       liga a fila ao áudio (com fade)
  js/link.js         regras timer ↔ música (puras)
  js/vlist.js        lista virtualizada com arrastar
  js/music.js        tela de música e barra do player
  js/mini.js         janela mini (só exibe e manda comandos)
  js/reports.js      cálculos dos relatórios (puros)
  js/reportsView.js  tela de relatórios e exportação
  js/theme.js        aparência clara/escura
  js/main.js         liga tudo à tela
src-tauri/           núcleo nativo (Rust)
  src/lib.rs         comandos: banco, agendador de fim de ciclo, sons
  src/db.rs          SQLite + migrações (esquema completo já criado)
  src/music.rs       varredura de pastas, metadados, capas, fila
  src/export.rs      Excel (rust_xlsxwriter) e PDF (WebView2)
```

Os dados ficam em `%APPDATA%\com.dhiego.pomodoro\pomodoro.db`.
