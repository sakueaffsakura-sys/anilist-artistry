# BA Importa

App Android separado (jan/2027, pedido do dono): copia para o Better Anime (betteranime.org, PHP + MySQL) as obras
da MediocreScan que estão publicadas no Better Mangá. Lê o Supabase do Better Mangá só com a chave pública (as
mesmas regras de um visitante) e nunca grava nele. Não faz nenhum pedido à MediocreScan: capa, sinopse e páginas
vêm do Better Mangá, então não há espera por minuto.

- Entrar: código de envio do painel do Better Anime (Mangás → Gerar código).
- Segundo plano (jan/2027): a cópia roda no serviço nativo `ImportaService` (primeiro plano, notificação com Parar, trava de Wi-Fi/CPU) com o motor `android-src/ImportaEngine.java`; a tela só mostra o estado (`ImportaPlugin`: start/stop/status/battery, evento `state`). `test/ImportaTest.java` roda o motor contra um Better Anime local.
- Envio: ações `work` e `chapters` do endpoint `/api/public/mediocre-ingest` do Better Anime (as mesmas do BA Estúdio),
  5 capítulos por pedido, 3 pedidos ao mesmo tempo; cada obra vai até o último capítulo.
- Compilado por `.github/workflows/ba-importa-apk.yml` (ramo `apk-betteranime`), release `ba-importa-apk`.
