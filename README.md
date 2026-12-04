# Pomodoro

Pomodoro para Windows, leve (Tauri) e 100% offline. Criado por Dhiego.

## Fase 1 (atual)
- Timer de foco, pausa curta e pausa longa, com tempos configuráveis
- Máquina de estados baseada no horário de término (não atrasa minimizado)
- Tarefas com estimativa de pomodoros
- Alarmes separados para o fim do foco e o fim da pausa, sons próprios importáveis e tique-taque opcional
- Notificações do Windows
- Estatísticas do dia
- Atalhos: Espaço (iniciar/pausar), R (reiniciar), S (pular)

## Próximas fases
2. Player de música + fila · 3. Integração música ↔ timer · 4. Janela mini · 5. Relatórios · 6. Ajustes finais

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
  js/main.js         liga tudo à tela
src-tauri/           núcleo nativo (Rust)
  src/lib.rs         comandos: banco, agendador de fim de ciclo, sons
  src/db.rs          SQLite + migrações (esquema completo já criado)
```

Os dados ficam em `%APPDATA%\com.dhiego.pomodoro\pomodoro.db`.
